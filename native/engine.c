/* engine.c: one Duktape heap behind a counting allocator, driven from a JavaScript host.
 *
 * Built to wasm32 with Emscripten (scripts/build-wasm.mjs). Duktape is included as source so that
 * internal struct sizes (and later the heap walk) are available.
 *
 * Memory: every allocation records its requested size. "live" is the sum of requested sizes, so the
 * allocator's own overhead is excluded. With 16-bit heap pointers (the lowmem variant) all Duktape memory
 * comes from one 256 KB arena, which those pointers can address; otherwise from malloc.
 *
 * Host interface (all exported functions are prefixed engine_):
 * - Values cross the boundary in a small binary encoding (see "Value encoding"), decoded straight onto
 *   the Duktape value stack, so no JSON text passes through the JS heap.
 * - The host refers to JS values by reference id. Ids index an array in the heap stash; id 0 is the
 *   global object. Functions are always passed to the host as references.
 * - Operations that return something return a result block (see "Result blocks"); the host frees it
 *   with engine_free.
 * - Host functions: engine_define_function installs a native whose calls go to Module.hostCall.
 */
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
/* Counts a request that Duktape gave up on after all its GC retries; scripts/build-wasm.mjs hooks it in. */
struct duk_heap;
static void sandbox_request_failed(struct duk_heap *heap);
/* Counts strings: set while Duktape allocates a string, and called as it frees one (scripts/build-wasm.mjs). */
static int sandbox_string_next;
static void sandbox_string_freed(void);
#include "duktape.c"
#include <emscripten.h>

#define EXPORT EMSCRIPTEN_KEEPALIVE

/* ------------------------------------------------------------------------------------------------
 * Counting allocator
 *
 * Each block's header keeps its requested size and a serial number, which the heap walk uses as an item's
 * id: unlike an address, it is never reused, so a new item cannot be mistaken for an old one.
 * --------------------------------------------------------------------------------------------- */

static uint32_t serial;

/* The next serial number; never 0, which marks a free block in the arena. */
static uint32_t next_serial(void) {
  if (++serial == 0) serial = 1;
  return serial;
}

#if defined(DUK_USE_HEAPPTR16)
/* Arena allocator. A 16-bit heap pointer is (address - eng_ptr_base) / 4, and 0 is NULL (see
 * native/config/lowmem.h), so every block must lie within 256 KB of the base. Best fit over a free list,
 * so small blocks fill small holes; freed blocks merge with free neighbours, and a block that grows takes
 * free space after it or before it. (lowmem grows the value stack a little on every call; with first fit
 * each move left a hole that the next small block split, until no large block was left.) Each block
 * starts with a 16-byte header; payloads are 8-byte aligned. */
#define ARENA_SIZE (256 * 1024 - 16)
#define MIN_BLOCK 32

typedef struct ablk {
  uint32_t size; /* whole block, header included; a multiple of 8 */
  uint32_t prev; /* size of the block before it in memory, 0 for the first */
  uint32_t req;  /* requested size, 0 when free */
  uint32_t used; /* the allocation's serial number (see next_serial), 0 when free */
} ablk;

typedef struct {
  ablk *next, *prev;
} afree; /* the payload of a free block */

static _Alignas(16) uint8_t arena[ARENA_SIZE];
static ablk *free_list;
char *eng_ptr_base;

#define FREE_LINKS(b) ((afree *) ((b) + 1))

static ablk *a_next(ablk *b) {
  uint8_t *n = (uint8_t *) b + b->size;
  return n < arena + ARENA_SIZE ? (ablk *) n : NULL;
}
static ablk *a_prev(ablk *b) { return b->prev ? (ablk *) ((uint8_t *) b - b->prev) : NULL; }

static void fl_push(ablk *b) {
  FREE_LINKS(b)->prev = NULL;
  FREE_LINKS(b)->next = free_list;
  if (free_list) FREE_LINKS(free_list)->prev = b;
  free_list = b;
}
static void fl_remove(ablk *b) {
  afree *f = FREE_LINKS(b);
  if (f->prev) FREE_LINKS(f->prev)->next = f->next;
  else free_list = f->next;
  if (f->next) FREE_LINKS(f->next)->prev = f->prev;
}

static void a_init(void) {
  ablk *b = (ablk *) arena;
  b->size = ARENA_SIZE;
  b->prev = b->req = b->used = 0;
  free_list = NULL;
  fl_push(b);
  eng_ptr_base = (char *) arena - 4; /* no block encodes to 0 */
}

/* Marks a block free and merges it with free neighbours. */
static void a_release(ablk *b) {
  b->used = 0;
  b->req = 0;
  ablk *n = a_next(b), *p = a_prev(b);
  if (n && !n->used) {
    fl_remove(n);
    b->size += n->size;
  }
  if (p && !p->used) {
    fl_remove(p);
    p->size += b->size;
    b = p;
  }
  if ((n = a_next(b))) n->prev = b->size;
  fl_push(b);
}

/* Cuts a used block down to need bytes, if the rest is worth a block of its own. */
static void a_trim(ablk *b, uint32_t need) {
  if (b->size - need < MIN_BLOCK) return;
  ablk *r = (ablk *) ((uint8_t *) b + need);
  r->size = b->size - need;
  r->prev = need;
  b->size = need;
  a_release(r); /* also updates the prev of the block after r */
}

static uint32_t a_need(size_t req) {
  size_t need = (req + sizeof(ablk) + 7) & ~(size_t) 7;
  return (uint32_t) (need < MIN_BLOCK ? MIN_BLOCK : need);
}

static void *raw_alloc(size_t req) {
  if (req > ARENA_SIZE) return NULL;
  uint32_t need = a_need(req);
  ablk *best = NULL;
  for (ablk *b = free_list; b; b = FREE_LINKS(b)->next) {
    if (b->size < need || (best && b->size >= best->size)) continue;
    best = b;
    if (b->size == need) break;
  }
  if (!best) return NULL;
  fl_remove(best);
  best->used = next_serial();
  a_trim(best, need);
  best->req = (uint32_t) req;
  return best + 1;
}
static size_t raw_size(void *ptr) { return ((ablk *) ptr - 1)->req; }
static uint32_t raw_serial(const void *ptr) { return ((const ablk *) ptr - 1)->used; }
static void raw_free(void *ptr) { a_release((ablk *) ptr - 1); }
static void *raw_realloc(void *ptr, size_t req) {
  ablk *b = (ablk *) ptr - 1, *n, *p;
  if (req > ARENA_SIZE) return NULL;
  uint32_t need = a_need(req);
  if (need > b->size) {
    n = a_next(b);
    p = a_prev(b);
    uint32_t after = n && !n->used ? n->size : 0, before = p && !p->used ? p->size : 0;
    if (b->size + after >= need) {
      before = 0; /* growing forwards is enough */
    } else if (b->size + after + before < need) {
      after = before = 0; /* neither is enough: move */
    }
    if (after) {
      fl_remove(n);
      b->size += after;
    }
    if (before) {
      uint32_t keep = b->req, serial = b->used; /* b's header may be overwritten by the move */
      fl_remove(p);
      p->size += b->size;
      p->used = serial;
      memmove(p + 1, ptr, keep);
      p->req = keep;
      b = p;
      ptr = b + 1;
    }
    if ((n = a_next(b))) n->prev = b->size;
  }
  if (need <= b->size) {
    a_trim(b, need);
    b->req = (uint32_t) req;
    return ptr;
  }
  void *q = raw_alloc(req);
  if (!q) return NULL;
  memcpy(q, ptr, b->req);
  ((ablk *) q - 1)->used = b->used; /* moved, still the same allocation */
  raw_free(ptr);
  return q;
}
#else
/* malloc, with the requested size and the serial number in a header before the payload. */
typedef union {
  struct {
    size_t size;
    uint32_t serial;
  };
  double align; /* keeps the payload 8-byte aligned */
} blk_hdr;
_Static_assert(sizeof(blk_hdr) == 8, "the serial number fits in the header's padding");

static void a_init(void) {}
static void *raw_alloc(size_t req) {
  blk_hdr *h = (blk_hdr *) malloc(sizeof(blk_hdr) + req);
  if (!h) return NULL;
  h->size = req;
  h->serial = next_serial();
  return h + 1;
}
static size_t raw_size(void *ptr) { return ((blk_hdr *) ptr - 1)->size; }
static uint32_t raw_serial(const void *ptr) { return ((const blk_hdr *) ptr - 1)->serial; }
static void raw_free(void *ptr) { free((blk_hdr *) ptr - 1); }
static void *raw_realloc(void *ptr, size_t req) {
  blk_hdr *h = (blk_hdr *) realloc((blk_hdr *) ptr - 1, sizeof(blk_hdr) + req);
  if (!h) return NULL;
  h->size = req;
  return h + 1;
}
#endif

static struct {
  double live, peak, peak_blocks, strings, peak_strings, blocks, allocs, total, max_req, max_engine_req, refused, oversize, max_oversize, failed;
  size_t limit;
  size_t block_limit; /* largest single block; 0 for none */
} st;

static duk_context *ctx;

/* Whether ptr is one of the engine's own growing blocks: a running thread's value stack or the string
 * table. They grow with what the engine does (deep calls, Array.prototype.join), not with what the app
 * keeps, so they are counted apart from the app's largest request. */
static int engine_block(void *ptr) {
  if (!ctx) return 0;
  duk_heap *heap = ((duk_hthread *) ctx)->heap;
  if (ptr == (void *) heap->heap_thread->valstack) return 1;
  if (heap->curr_thread && ptr == (void *) heap->curr_thread->valstack) return 1;
#if defined(DUK_USE_STRTAB_PTRCOMP)
  return ptr == (void *) heap->strtable16;
#else
  return ptr == (void *) heap->strtable;
#endif
}

static void reset_peak(void) {
  st.peak = st.live;
  st.peak_blocks = st.blocks;
  st.peak_strings = st.strings;
  st.max_req = 0;
  st.max_engine_req = 0;
}

static void note_grow(size_t req, int engine) {
  if (st.live > st.peak) {
    st.peak = st.live;
    st.peak_blocks = st.blocks;
    st.peak_strings = st.strings;
  }
  double *max = engine ? &st.max_engine_req : &st.max_req;
  if (req > *max) *max = (double) req;
  st.allocs++;
}

/* A GC's own requests (compacting objects) are not counted: the GC goes on without them, unseen by scripts. */
static void sandbox_request_failed(duk_heap *heap) {
  if (!heap->ms_running) st.failed++;
}

/* Counts a refused attempt in *count; returns NULL, the refusal. */
static void *refuse(double *count) {
  (*count)++;
  return NULL;
}

/* Whether a request for size bytes is over the block limit; if so, notes it as the largest such request. */
static int over_block_limit(size_t size) {
  if (!st.block_limit || size <= st.block_limit) return 0;
  if (size > st.max_oversize) st.max_oversize = (double) size;
  return 1;
}

static void *eng_alloc(void *ud, duk_size_t size) {
  (void) ud;
  if (size == 0) return NULL;
  if (over_block_limit(size)) return refuse(&st.oversize);
  if (st.limit && st.live + size > st.limit) return refuse(&st.refused);
  void *p = raw_alloc(size);
  if (!p) return refuse(&st.refused);
  st.blocks++;
  /* A GC's own requests during a string's allocation retries are not the string. */
  if (sandbox_string_next && !(ctx && ((duk_hthread *) ctx)->heap->ms_running)) {
    sandbox_string_next = 0;
    st.strings++;
  }
  st.total += size;
  st.live += size;
  note_grow(size, 0);
  return p;
}

static void sandbox_string_freed(void) { st.strings--; }

static void eng_free(void *ud, void *ptr) {
  (void) ud;
  if (!ptr) return;
  st.live -= raw_size(ptr);
  st.blocks--;
  raw_free(ptr);
}

static void *eng_realloc(void *ud, void *ptr, duk_size_t size) {
  if (!ptr) return eng_alloc(ud, size);
  if (size == 0) { eng_free(ud, ptr); return NULL; }
  size_t old = raw_size(ptr);
  int engine = size > old && engine_block(ptr);
  if (size > old && over_block_limit(size)) return refuse(&st.oversize);
  if (size > old && st.limit && st.live - old + size > st.limit) return refuse(&st.refused);
  void *n = raw_realloc(ptr, size);
  if (!n) return refuse(&st.refused);
  st.live = st.live - old + size;
  if (size > old) {
    st.total += size - old;
    note_grow(size, engine);
  }
  return n;
}

static void eng_fatal(void *ud, const char *msg) {
  (void) ud;
  fprintf(stderr, "duktape fatal: %s\n", msg ? msg : "(null)");
  abort();
}

/* ------------------------------------------------------------------------------------------------
 * Growable byte buffer (C memory, outside the Duktape heap, so it is never counted)
 * --------------------------------------------------------------------------------------------- */

typedef struct {
  uint8_t *data;
  size_t len, cap;
} bytes_t;

static void b_reserve(bytes_t *b, size_t extra) {
  if (b->len + extra <= b->cap) return;
  size_t cap = b->cap ? b->cap * 2 : 64;
  while (cap < b->len + extra) cap *= 2;
  uint8_t *d = (uint8_t *) realloc(b->data, cap);
  if (!d) abort();
  b->data = d;
  b->cap = cap;
}
static void b_put(bytes_t *b, const void *src, size_t n) {
  b_reserve(b, n);
  memcpy(b->data + b->len, src, n);
  b->len += n;
}
static void b_u8(bytes_t *b, uint8_t v) { b_put(b, &v, 1); }
static void b_u32(bytes_t *b, uint32_t v) { b_put(b, &v, 4); } /* wasm32 is little-endian */
static void b_f64(bytes_t *b, double v) { b_put(b, &v, 8); }

/* ------------------------------------------------------------------------------------------------
 * References: an array in the heap stash, plus a free list in C memory
 * --------------------------------------------------------------------------------------------- */

static uint32_t *free_ids;
static size_t free_count, free_cap;
static uint32_t next_id;

#define REF_PRESIZE 64 /* slots allocated at init, before any app code runs */

static void push_refs(duk_context *c) {
  duk_push_heap_stash(c);
  duk_get_prop_string(c, -1, "r");
  duk_remove(c, -2);
}

/* Stores the value at the stack top as a new reference; pops it. */
static uint32_t ref_store(duk_context *c) {
  uint32_t id;
  if (free_count) id = free_ids[--free_count];
  else id = next_id++;
  push_refs(c);
  duk_swap_top(c, -2);
  duk_put_prop_index(c, -2, id);
  duk_pop(c);
  return id;
}

/* Pushes a referenced value; throws if the id is not live. */
static void ref_push(duk_context *c, uint32_t id) {
  push_refs(c);
  duk_get_prop_index(c, -1, id);
  duk_remove(c, -2);
  if (id >= next_id || duk_is_undefined(c, -1)) {
    duk_error(c, DUK_ERR_REFERENCE_ERROR, "invalid reference %u", (unsigned) id);
  }
}

/* ------------------------------------------------------------------------------------------------
 * Value encoding (little-endian)
 *
 *   0 undefined   1 null   2 false   3 true
 *   4 number:  f64
 *   5 string:  u32 byte length, UTF-8 bytes (CESU-8 from Duktape for characters outside the BMP)
 *   6 array:   u32 count, values
 *   7 object:  u32 count, (u32 key length, key bytes, value) * count
 *   8 ref:     u32 id
 *   9 bytes:   u32 length, bytes (a Uint8Array)
 * --------------------------------------------------------------------------------------------- */

enum { T_UNDEF, T_NULL, T_FALSE, T_TRUE, T_NUM, T_STR, T_ARR, T_OBJ, T_REF, T_BYTES };
#define MAX_DEPTH 32

typedef struct {
  const uint8_t *p, *end;
} reader_t;

static uint32_t rd_u32(duk_context *c, reader_t *r) {
  if (r->end - r->p < 4) duk_error(c, DUK_ERR_ERROR, "truncated value");
  uint32_t v;
  memcpy(&v, r->p, 4);
  r->p += 4;
  return v;
}

static void push_decoded(duk_context *c, reader_t *r, int depth) {
  if (r->p >= r->end) duk_error(c, DUK_ERR_ERROR, "truncated value");
  if (depth > MAX_DEPTH) duk_error(c, DUK_ERR_RANGE_ERROR, "value nested too deeply");
  uint8_t tag = *r->p++;
  uint32_t n, i;
  switch (tag) {
    case T_UNDEF: duk_push_undefined(c); break;
    case T_NULL: duk_push_null(c); break;
    case T_FALSE: duk_push_false(c); break;
    case T_TRUE: duk_push_true(c); break;
    case T_NUM: {
      double d;
      if (r->end - r->p < 8) duk_error(c, DUK_ERR_ERROR, "truncated value");
      memcpy(&d, r->p, 8);
      r->p += 8;
      duk_push_number(c, d);
      break;
    }
    case T_STR:
      n = rd_u32(c, r);
      if ((uint32_t) (r->end - r->p) < n) duk_error(c, DUK_ERR_ERROR, "truncated value");
      duk_push_lstring(c, (const char *) r->p, n);
      r->p += n;
      break;
    case T_ARR:
      n = rd_u32(c, r);
      duk_push_array(c);
      for (i = 0; i < n; i++) {
        push_decoded(c, r, depth + 1);
        duk_put_prop_index(c, -2, i);
      }
      break;
    case T_OBJ:
      n = rd_u32(c, r);
      duk_push_object(c);
      for (i = 0; i < n; i++) {
        uint32_t kl = rd_u32(c, r);
        if ((uint32_t) (r->end - r->p) < kl) duk_error(c, DUK_ERR_ERROR, "truncated value");
        duk_push_lstring(c, (const char *) r->p, kl);
        r->p += kl;
        push_decoded(c, r, depth + 1);
        duk_put_prop(c, -3);
      }
      break;
    case T_REF:
      ref_push(c, rd_u32(c, r));
      break;
    case T_BYTES: {
      n = rd_u32(c, r);
      if ((uint32_t) (r->end - r->p) < n) duk_error(c, DUK_ERR_ERROR, "truncated value");
      void *buf = duk_push_fixed_buffer(c, n);
      if (n) memcpy(buf, r->p, n);
      r->p += n;
      duk_push_buffer_object(c, -1, 0, n, DUK_BUFOBJ_UINT8ARRAY);
      duk_remove(c, -2);
      break;
    }
    default:
      duk_error(c, DUK_ERR_ERROR, "unknown value tag %d", (int) tag);
  }
}

static void encode_string(duk_context *c, duk_idx_t idx, bytes_t *b) {
  duk_size_t len;
  const char *s = duk_get_lstring(c, idx, &len);
  b_u32(b, (uint32_t) len);
  b_put(b, s, len);
}

/* Encodes the value at idx. Functions become new references. May allocate in the Duktape heap
 * (enumerators, references), so call it inside a protected call. */
static void encode_value(duk_context *c, duk_idx_t idx, bytes_t *b, int depth) {
  idx = duk_require_normalize_index(c, idx);
  if (depth > MAX_DEPTH) duk_error(c, DUK_ERR_RANGE_ERROR, "value nested too deeply (or cyclic)");
  switch (duk_get_type(c, idx)) {
    case DUK_TYPE_UNDEFINED: b_u8(b, T_UNDEF); return;
    case DUK_TYPE_NULL: b_u8(b, T_NULL); return;
    case DUK_TYPE_BOOLEAN: b_u8(b, duk_get_boolean(c, idx) ? T_TRUE : T_FALSE); return;
    case DUK_TYPE_NUMBER: b_u8(b, T_NUM); b_f64(b, duk_get_number(c, idx)); return;
    case DUK_TYPE_STRING: b_u8(b, T_STR); encode_string(c, idx, b); return;
    case DUK_TYPE_LIGHTFUNC:
      duk_dup(c, idx);
      b_u8(b, T_REF);
      b_u32(b, ref_store(c));
      return;
    case DUK_TYPE_BUFFER:
    case DUK_TYPE_OBJECT:
      break;
    default: /* pointer, none */
      b_u8(b, T_UNDEF);
      return;
  }
  if (duk_is_function(c, idx)) {
    duk_dup(c, idx);
    b_u8(b, T_REF);
    b_u32(b, ref_store(c));
    return;
  }
  if (duk_is_buffer_data(c, idx)) {
    duk_size_t len;
    void *p = duk_get_buffer_data(c, idx, &len);
    b_u8(b, T_BYTES);
    b_u32(b, (uint32_t) len);
    b_put(b, p, len);
    return;
  }
  if (duk_is_array(c, idx)) {
    uint32_t n = (uint32_t) duk_get_length(c, idx), i;
    b_u8(b, T_ARR);
    b_u32(b, n);
    for (i = 0; i < n; i++) {
      duk_get_prop_index(c, idx, i);
      encode_value(c, -1, b, depth + 1);
      duk_pop(c);
    }
    return;
  }
  /* Plain object: own enumerable properties. */
  b_u8(b, T_OBJ);
  size_t count_at = b->len;
  uint32_t count = 0;
  b_u32(b, 0);
  duk_enum(c, idx, DUK_ENUM_OWN_PROPERTIES_ONLY);
  while (duk_next(c, -1, 1)) {
    encode_string(c, -2, b);
    encode_value(c, -1, b, depth + 1);
    duk_pop_2(c);
    count++;
  }
  duk_pop(c);
  memcpy(b->data + count_at, &count, 4);
}

/* ------------------------------------------------------------------------------------------------
 * Result blocks: u32 total length, u8 status (0 ok, 1 error), payload.
 * ok: one encoded value. error: u32 name length, name, u32 message length, message.
 * --------------------------------------------------------------------------------------------- */

static uint8_t *finish(bytes_t *b) {
  uint32_t len = (uint32_t) b->len;
  memcpy(b->data, &len, 4);
  return b->data;
}

static void begin(bytes_t *b, uint8_t status) {
  b->len = 0;
  b_u32(b, 0);
  b_u8(b, status);
}

/* Builds an error block from the error value at the stack top (and pops it). Never throws. */
static uint8_t *error_result(duk_context *c) {
  bytes_t b = {0};
  begin(&b, 1);
  const char *name = "Error";
  if (duk_is_error(c, -1)) {
    /* Reading .name could run a getter; safe_to_string-style fallbacks keep this exception-free. */
    if (duk_get_prop_string(c, -1, "name") && duk_is_string(c, -1)) name = duk_get_string(c, -1);
    size_t nl = strlen(name);
    b_u32(&b, (uint32_t) nl);
    b_put(&b, name, nl);
    duk_pop(c);
    duk_get_prop_string(c, -1, "message");
    const char *msg = duk_is_string(c, -1) ? duk_get_string(c, -1) : "";
    size_t ml = strlen(msg);
    b_u32(&b, (uint32_t) ml);
    b_put(&b, msg, ml);
    duk_pop(c);
  } else {
    /* A thrown non-Error value: name "Error", message = its string form. */
    size_t nl = strlen(name);
    b_u32(&b, (uint32_t) nl);
    b_put(&b, name, nl);
    const char *msg = duk_safe_to_string(c, -1);
    size_t ml = strlen(msg);
    b_u32(&b, (uint32_t) ml);
    b_put(&b, msg, ml);
  }
  duk_pop(c);
  return finish(&b);
}

/* ------------------------------------------------------------------------------------------------
 * Protected operations. Each export fills an op_t on the C stack and runs one op_* function in a
 * protected call, so host functions can call back into the engine (re-entrancy) safely.
 * --------------------------------------------------------------------------------------------- */

#define F_AS_REF 1 /* return the result as a reference instead of by value */
#define F_STRICT 2 /* compile as strict code */

enum { K_PROGRAM, K_FUNCTION_BODY, K_EXPRESSION };

typedef struct {
  int flags;
  bytes_t out;
  /* eval */
  const uint8_t *src;
  size_t len;
  const char *name;
  int kind;
  /* call / get / set / define */
  uint32_t fn, target;
  reader_t args, key, value;
  int id;
} op_t;

/* Encodes the value at the stack top as the ok result of `o`. */
static void encode_result(duk_context *c, op_t *o) {
  begin(&o->out, 0);
  if ((o->flags & F_AS_REF) && duk_check_type_mask(c, -1, DUK_TYPE_MASK_OBJECT | DUK_TYPE_MASK_LIGHTFUNC | DUK_TYPE_MASK_BUFFER)) {
    duk_dup_top(c);
    b_u8(&o->out, T_REF);
    b_u32(&o->out, ref_store(c));
  } else {
    encode_value(c, -1, &o->out, 0); /* primitives are always returned by value */
  }
}

/* ------------------------------------------------------------------------------------------------
 * Code origins: which source (main.js, t.xml onLoad, ext1.js, ...) each compiled function's code came
 * from, and the function's place in it (0 = the top level, then inner functions in source order).
 * Closures share their template's code buffer, so tagging the buffers at compile time covers every
 * closure made later. Kept in C memory; entries of freed code are dropped by tags_prune().
 * --------------------------------------------------------------------------------------------- */

typedef struct {
  const void *code;
  uint32_t source, index;
} tag_t;

static tag_t *tags;
static size_t tag_count, tag_cap;
static char **sources;
static size_t source_count;

static uint32_t source_id(const char *name) {
  for (size_t i = 0; i < source_count; i++)
    if (strcmp(sources[i], name) == 0) return (uint32_t) i;
  sources = (char **) realloc(sources, (source_count + 1) * sizeof(char *));
  if (!sources) abort();
  sources[source_count] = strdup(name);
  return (uint32_t) source_count++;
}

static const tag_t *tag_find(const void *code) {
  for (size_t i = 0; i < tag_count; i++)
    if (tags[i].code == code) return &tags[i];
  return NULL;
}

static void tag_put(const void *code, uint32_t source, uint32_t index) {
  tag_t *t = (tag_t *) tag_find(code);
  if (!t) {
    if (tag_count == tag_cap) {
      tag_cap = tag_cap ? tag_cap * 2 : 64;
      tags = (tag_t *) realloc(tags, tag_cap * sizeof(tag_t));
      if (!tags) abort();
    }
    t = &tags[tag_count++];
  }
  t->code = code;
  t->source = source;
  t->index = index;
}

static int ptr_cmp(const void *a, const void *b) {
  uintptr_t x = (uintptr_t) * (const void *const *) a, y = (uintptr_t) * (const void *const *) b;
  return x < y ? -1 : x > y;
}

/* Drops the tags of code buffers that no longer exist, and sorts the rest by code (for tag_lookup). */
static void tags_prune(duk_heap *heap) {
  size_t n = 0, cap = 64;
  const void **live = (const void **) malloc(cap * sizeof(void *));
  if (!live) abort();
  for (duk_heaphdr *h = heap->heap_allocated; h; h = DUK_HEAPHDR_GET_NEXT(heap, h)) {
    if (DUK_HEAPHDR_GET_TYPE(h) != DUK_HTYPE_OBJECT || !DUK_HOBJECT_IS_COMPFUNC((duk_hobject *) h)) continue;
    if (n == cap) {
      cap *= 2;
      live = (const void **) realloc(live, cap * sizeof(void *));
      if (!live) abort();
    }
    live[n++] = DUK_HCOMPFUNC_GET_DATA(heap, (duk_hcompfunc *) h);
  }
  qsort(live, n, sizeof(void *), ptr_cmp);
  size_t kept = 0;
  for (size_t i = 0; i < tag_count; i++)
    if (bsearch(&tags[i].code, live, n, sizeof(void *), ptr_cmp)) tags[kept++] = tags[i];
  tag_count = kept;
  free(live);
  qsort(tags, tag_count, sizeof(tag_t), ptr_cmp); /* code is the first field */
}

/* tag_find for a heap walk, which runs right after tags_prune sorted the tags. */
static const tag_t *tag_lookup(const void *code) {
  return (const tag_t *) bsearch(&code, tags, tag_count, sizeof(tag_t), ptr_cmp);
}

static void tag_tree(duk_heap *heap, duk_hcompfunc *f, uint32_t source, uint32_t *next) {
  duk_hbuffer_fixed *code = DUK_HCOMPFUNC_GET_DATA(heap, f);
  if (!code) return;
  tag_put(code, source, (*next)++);
  duk_hobject **fn = DUK_HCOMPFUNC_GET_FUNCS_BASE(heap, f), **end = DUK_HCOMPFUNC_GET_FUNCS_END(heap, f);
  for (; fn < end; fn++)
    if (*fn && DUK_HOBJECT_IS_COMPFUNC(*fn)) tag_tree(heap, (duk_hcompfunc *) *fn, source, next);
}

/* Tags the function just compiled (at the stack top) and its inner functions. */
static void tag_compiled(duk_context *c, const char *name) {
  duk_heap *heap = ((duk_hthread *) c)->heap;
  duk_hobject *f = duk_get_hobject(c, -1);
  if (!f || !DUK_HOBJECT_IS_COMPFUNC(f)) return;
  if (tag_count >= 1024 && tag_count == tag_cap) tags_prune(heap);
  uint32_t next = 0;
  tag_tree(heap, (duk_hcompfunc *) f, source_id(name ? name : "eval"), &next);
}

static duk_ret_t op_eval(duk_context *c, void *udata) {
  op_t *o = (op_t *) udata;
  /* Wrap in C memory, so the source never becomes a JS string. */
  const char *pre = "", *post = "";
  duk_uint_t flags = 0;
  if (o->kind == K_FUNCTION_BODY) { pre = "function(){"; post = "\n}"; flags = DUK_COMPILE_FUNCTION; }
  else if (o->kind == K_EXPRESSION) { pre = "("; post = "\n)"; flags = DUK_COMPILE_EVAL; }
  if (o->flags & F_STRICT) flags |= DUK_COMPILE_STRICT;
  size_t pl = strlen(pre), sl = strlen(post);
  char *buf = (char *) malloc(pl + o->len + sl);
  if (!buf) duk_error(c, DUK_ERR_RANGE_ERROR, "out of memory");
  memcpy(buf, pre, pl);
  memcpy(buf + pl, o->src, o->len);
  memcpy(buf + pl + o->len, post, sl);
  duk_push_string(c, o->name);
  int rc = duk_pcompile_lstring_filename(c, flags, buf, pl + o->len + sl);
  free(buf);
  if (rc != 0) return duk_throw(c);
  tag_compiled(c, o->name);
  if (o->kind != K_FUNCTION_BODY) duk_call(c, 0); /* run the program / evaluate the expression */
  encode_result(c, o);
  return 0;
}

static duk_ret_t op_call(duk_context *c, void *udata) {
  op_t *o = (op_t *) udata;
  ref_push(c, o->fn);
  push_decoded(c, &o->args, 0);
  uint32_t n = rd_u32(c, &o->args);
  duk_require_stack(c, (duk_idx_t) n);
  for (uint32_t i = 0; i < n; i++) push_decoded(c, &o->args, 0);
  duk_call_method(c, (duk_idx_t) n);
  encode_result(c, o);
  return 0;
}

static duk_ret_t op_get(duk_context *c, void *udata) {
  op_t *o = (op_t *) udata;
  ref_push(c, o->target);
  push_decoded(c, &o->key, 0);
  duk_get_prop(c, -2);
  encode_result(c, o);
  return 0;
}

static duk_ret_t op_set(duk_context *c, void *udata) {
  op_t *o = (op_t *) udata;
  ref_push(c, o->target);
  push_decoded(c, &o->key, 0);
  push_decoded(c, &o->value, 0);
  duk_put_prop(c, -3);
  duk_push_undefined(c);
  encode_result(c, o);
  return 0;
}

static duk_ret_t native_trampoline(duk_context *c);

static duk_ret_t op_define(duk_context *c, void *udata) {
  op_t *o = (op_t *) udata;
  ref_push(c, o->target);
  duk_push_c_function(c, native_trampoline, DUK_VARARGS);
  duk_set_magic(c, -1, o->id);
  duk_put_prop_string(c, -2, o->name);
  duk_push_undefined(c);
  encode_result(c, o);
  return 0;
}

static uint8_t *run(duk_safe_call_function fn, op_t *o) {
  if (duk_safe_call(ctx, fn, o, 0, 1) != DUK_EXEC_SUCCESS) {
    free(o->out.data);
    return error_result(ctx);
  }
  duk_pop(ctx);
  return finish(&o->out);
}

/* ------------------------------------------------------------------------------------------------
 * Host functions
 * --------------------------------------------------------------------------------------------- */

/* Calls Module.hostCall(id, argsPtr, argsLen). The host returns a result block it allocated with
 * _malloc (freed here), or 0 for undefined. */
EM_JS(uint8_t *, host_call, (int id, const uint8_t *args, int len), {
  return Module.hostCall(id, args, len);
});

static duk_ret_t encode_args(duk_context *c, void *udata) {
  bytes_t *b = (bytes_t *) udata;
  duk_idx_t n = duk_get_top(c);
  b_u32(b, (uint32_t) n);
  for (duk_idx_t i = 0; i < n; i++) encode_value(c, i, b, 0);
  return 0;
}

static duk_ret_t decode_reader(duk_context *c, void *udata) {
  push_decoded(c, (reader_t *) udata, 0);
  return 1;
}

static void copy_field(reader_t *r, char *dst, size_t cap) {
  uint32_t n = 0;
  if (r->end - r->p >= 4) { memcpy(&n, r->p, 4); r->p += 4; }
  if (n > (uint32_t) (r->end - r->p)) n = (uint32_t) (r->end - r->p);
  size_t k = n < cap - 1 ? n : cap - 1;
  memcpy(dst, r->p, k);
  dst[k] = 0;
  r->p += n;
}

static duk_ret_t native_trampoline(duk_context *c) {
  static char err_name[64], err_msg[512]; /* used only between reading and throwing */
  int id = duk_get_current_magic(c);
  bytes_t args = {0};
  /* One result slot: on failure it holds the error. */
  if (duk_safe_call(c, encode_args, &args, duk_get_top(c), 1) != DUK_EXEC_SUCCESS) {
    free(args.data);
    return duk_throw(c);
  }
  duk_pop(c); /* the (undefined) result of encode_args */
  uint8_t *res = host_call(id, args.data, (int) args.len);
  free(args.data);
  if (!res) return 0;

  uint32_t total;
  memcpy(&total, res, 4);
  reader_t r = {res + 5, res + total};
  if (res[4] == 0) {
    duk_int_t rc = duk_safe_call(c, decode_reader, &r, 0, 1);
    free(res);
    if (rc != DUK_EXEC_SUCCESS) return duk_throw(c);
    return 1;
  }
  copy_field(&r, err_name, sizeof(err_name));
  copy_field(&r, err_msg, sizeof(err_msg));
  free(res);
  duk_errcode_t code = DUK_ERR_ERROR;
  if (!strcmp(err_name, "TypeError")) code = DUK_ERR_TYPE_ERROR;
  else if (!strcmp(err_name, "RangeError")) code = DUK_ERR_RANGE_ERROR;
  else if (!strcmp(err_name, "ReferenceError")) code = DUK_ERR_REFERENCE_ERROR;
  else if (!strcmp(err_name, "SyntaxError")) code = DUK_ERR_SYNTAX_ERROR;
  return duk_error(c, code, "%s", err_msg);
}

/* ------------------------------------------------------------------------------------------------
 * Exports
 * --------------------------------------------------------------------------------------------- */

static duk_ret_t init_refs(duk_context *c, void *udata) {
  (void) udata;
  duk_push_heap_stash(c);
  duk_push_array(c);
  /* Presize the array part, so that holding references later does not grow it. */
  duk_push_undefined(c);
  duk_put_prop_index(c, -2, REF_PRESIZE - 1);
  duk_push_global_object(c);
  duk_put_prop_index(c, -2, 0); /* id 0: the global object */
  duk_put_prop_string(c, -2, "r");
  duk_pop(c);
  return 0;
}

EXPORT int engine_init(double limit, double block_limit) {
  memset(&st, 0, sizeof(st));
  a_init();
  ctx = duk_create_heap(eng_alloc, eng_realloc, eng_free, NULL, eng_fatal);
  if (!ctx) return 1;
  free_count = 0;
  next_id = 1;
  if (duk_safe_call(ctx, init_refs, NULL, 0, 1) != DUK_EXEC_SUCCESS) return 2;
  duk_pop(ctx);
  duk_gc(ctx, 0);
  duk_gc(ctx, 0);
  st.limit = (size_t) limit;
  st.block_limit = (size_t) block_limit;
  reset_peak();
  return 0;
}

EXPORT void engine_destroy(void) {
  if (ctx) duk_destroy_heap(ctx);
  ctx = NULL;
  free(free_ids);
  free_ids = NULL;
  free_cap = free_count = 0;
  free(tags);
  tags = NULL;
  tag_count = tag_cap = 0;
  for (size_t i = 0; i < source_count; i++) free(sources[i]);
  free(sources);
  sources = NULL;
  source_count = 0;
}

/* kind: 0 program (returns its completion value), 1 function body (returns the function), 2 expression. */
EXPORT uint8_t *engine_eval(const uint8_t *src, int len, const char *name, int kind, int flags) {
  op_t o = {0};
  o.flags = flags;
  o.src = src;
  o.len = (size_t) len;
  o.name = name;
  o.kind = kind;
  return run(op_eval, &o);
}

/* args: the this value, then a u32 count and that many values. */
EXPORT uint8_t *engine_call(uint32_t fn, const uint8_t *args, int len, int flags) {
  op_t o = {0};
  o.flags = flags;
  o.fn = fn;
  o.args.p = args;
  o.args.end = args + len;
  return run(op_call, &o);
}

EXPORT uint8_t *engine_get(uint32_t target, const uint8_t *key, int key_len, int flags) {
  op_t o = {0};
  o.flags = flags;
  o.target = target;
  o.key.p = key;
  o.key.end = key + key_len;
  return run(op_get, &o);
}

EXPORT uint8_t *engine_set(uint32_t target, const uint8_t *key, int key_len, const uint8_t *value, int value_len) {
  op_t o = {0};
  o.target = target;
  o.key.p = key;
  o.key.end = key + key_len;
  o.value.p = value;
  o.value.end = value + value_len;
  return run(op_set, &o);
}

/* Installs a host function `name` on the referenced object; calls go to Module.hostCall(id, ...). */
EXPORT uint8_t *engine_define_function(uint32_t target, const char *name, int id) {
  op_t o = {0};
  o.target = target;
  o.name = name;
  o.id = id;
  return run(op_define, &o);
}

static duk_ret_t op_release(duk_context *c, void *udata) {
  uint32_t id = *(uint32_t *) udata;
  push_refs(c);
  duk_push_undefined(c);
  duk_put_prop_index(c, -2, id);
  duk_pop(c);
  return 0;
}

EXPORT void engine_release(uint32_t id) {
  if (id == 0 || id >= next_id) return;
  duk_int_t rc = duk_safe_call(ctx, op_release, &id, 0, 1);
  duk_pop(ctx);
  if (rc != DUK_EXEC_SUCCESS) return;
  if (free_count == free_cap) {
    free_cap = free_cap ? free_cap * 2 : 64;
    free_ids = (uint32_t *) realloc(free_ids, free_cap * sizeof(uint32_t));
    if (!free_ids) abort();
  }
  free_ids[free_count++] = id;
}

EXPORT void engine_free(void *p) { free(p); }

EXPORT void engine_gc(void) {
  duk_gc(ctx, 0);
  duk_gc(ctx, 0);
}

EXPORT void engine_reset_peak(void) { reset_peak(); }

EXPORT void engine_set_limit(double limit) { st.limit = (size_t) limit; }

EXPORT void engine_set_block_limit(double block_limit) { st.block_limit = (size_t) block_limit; }

/* out[0..13]: live, peak, blocks, allocations, total allocated, largest request, attempts refused for the
 * heap limit, largest request for an engine block (see engine_block), attempts refused for the block limit,
 * the largest of those, requests that failed, blocks allocated when the peak was reached, strings
 * allocated, strings allocated when the peak was reached. */
EXPORT void engine_stats(double *out) {
  out[0] = st.live;
  out[1] = st.peak;
  out[2] = st.blocks;
  out[3] = st.allocs;
  out[4] = st.total;
  out[5] = st.max_req;
  out[6] = st.refused;
  out[7] = st.max_engine_req;
  out[8] = st.oversize;
  out[9] = st.max_oversize;
  out[10] = st.failed;
  out[11] = st.peak_blocks;
  out[12] = st.strings;
  out[13] = st.peak_strings;
}

/* ------------------------------------------------------------------------------------------------
 * Heap walk: every string, object and buffer in the heap, with the bytes its allocations take.
 *
 * Result (JSON, C memory; the host frees it with engine_free):
 *   {"live": <bytes>, "blocks": <count>, "items": [[kind, bytes, blocks, id, "description"(, "source")], ...]}
 * kind: 0 string, 1 object, 2 array, 3 function, 4 code (a compiled function's bytecode and constants,
 * shared by its closures), 5 native function, 6 scope, 7 buffer, 8 thread (value stack, call stack).
 * id is the serial number of the item's allocation (see raw_serial): never reused, so the host can tell
 * new items from old.
 * source, for functions and code: what the code was compiled from (main.js, t.xml onLoad, ...).
 * Bytes are what Duktape asked the allocator for, and an item's blocks are its allocations; "live" and
 * "blocks" minus their sums are the engine's own blocks (heap struct, string table).
 *
 * The walk reads Duktape's structures directly and allocates nothing in the Duktape heap, so it cannot
 * trigger a GC. It borrows the mark-and-sweep REACHABLE flag to note buffers already counted (code, and
 * the data of typed arrays, which counts with the array), and clears it again.
 * --------------------------------------------------------------------------------------------- */

enum { K_STRING, K_OBJECT, K_ARRAY, K_FUNCTION, K_CODE, K_NATIVE, K_SCOPE, K_BUFFER, K_THREAD };

#define DESC_MAX 48

/* Appends up to `max` bytes of `s` as JSON string content (no quotes), cut at a UTF-8 boundary. */
static void json_text(bytes_t *b, const uint8_t *s, size_t len, size_t max) {
  size_t n = len < max ? len : max;
  while (n > 0 && n < len && (s[n] & 0xc0) == 0x80) n--;
  for (size_t i = 0; i < n; i++) {
    uint8_t c = s[i];
    if (c == '"' || c == '\\') {
      b_u8(b, '\\');
      b_u8(b, c);
    } else if (c < 0x20 || c == 0x7f) {
      b_u8(b, ' ');
    } else {
      b_u8(b, c);
    }
  }
  if (n < len) b_put(b, "...", 3);
}

static void json_cstr(bytes_t *b, const char *s) { json_text(b, (const uint8_t *) s, strlen(s), DESC_MAX); }

/* A string's text; symbols (hidden ones included) are marked and their prefix byte dropped. */
static void json_hstring(bytes_t *b, duk_hstring *h, size_t max) {
  const uint8_t *d = DUK_HSTRING_GET_DATA(h);
  size_t len = DUK_HSTRING_GET_BYTELEN(h);
  if (DUK_HSTRING_HAS_SYMBOL(h)) {
    b_put(b, "(internal) ", 11);
    d++;
    len--;
  }
  json_text(b, d, len, max);
}

/* A function's own "name" data property, if it is a non-empty string. Does not allocate. */
static duk_hstring *own_name(duk_heap *heap, duk_hobject *f) {
  duk_tval *tv = duk_hobject_find_entry_tval_ptr_stridx(heap, f, DUK_STRIDX_NAME);
  if (!tv || !DUK_TVAL_IS_STRING(tv)) return NULL;
  duk_hstring *name = DUK_TVAL_GET_STRING(tv);
  return DUK_HSTRING_GET_BYTELEN(name) > 0 ? name : NULL;
}

/* The first few own property names: "{a, b, c, ...}". Symbols are skipped. */
static void json_keys(bytes_t *b, duk_heap *heap, duk_hobject *o) {
  size_t shown = 0, start = b->len;
  b_u8(b, '{');
  for (duk_uint_fast32_t i = 0; i < DUK_HOBJECT_GET_ENEXT(o); i++) {
    duk_hstring *k = DUK_HOBJECT_E_GET_KEY(heap, o, i);
    if (!k || DUK_HSTRING_GET_BYTELEN(k) == 0 || DUK_HSTRING_HAS_SYMBOL(k)) continue;
    if (b->len - start > DESC_MAX) {
      b_put(b, ", ...", 5);
      break;
    }
    if (shown++) b_put(b, ", ", 2);
    json_hstring(b, k, 16);
  }
  b_u8(b, '}');
}

static void function_name(bytes_t *b, duk_heap *heap, duk_hobject *f) {
  duk_hstring *name = own_name(heap, f);
  if (name) json_hstring(b, name, 32);
  else b_put(b, "(anonymous)", 11);
}

/* A compiled function: where its code came from ("main.js, function 3"), then its name if it has one. */
static void compiled_function(bytes_t *b, duk_heap *heap, duk_hcompfunc *f, const tag_t *t) {
  if (!t) {
    function_name(b, heap, (duk_hobject *) f);
    return;
  }
  char tmp[24];
  json_cstr(b, sources[t->source]);
  if (t->index == 0) b_put(b, ", top level", 11);
  else b_put(b, tmp, (size_t) snprintf(tmp, sizeof(tmp), ", function %lu", (unsigned long) t->index));
  duk_hstring *name = own_name(heap, (duk_hobject *) f);
  if (name) {
    b_put(b, ": ", 2);
    json_hstring(b, name, 32);
  }
}

/* Starts an item; `block` is the start of its allocation, which gives its id. */
static void item(bytes_t *b, int kind, size_t bytes, size_t blocks, const void *block) {
  char tmp[64];
  int n = snprintf(tmp, sizeof(tmp), "%s[%d,%lu,%lu,%lu,\"", b->len > 1 && b->data[b->len - 1] != '[' ? "," : "", kind,
                   (unsigned long) bytes, (unsigned long) blocks, (unsigned long) raw_serial(block));
  b_put(b, tmp, (size_t) n);
}

static void item_end(bytes_t *b) { b_put(b, "\"]", 2); }

/* Ends an item with the source its code came from, if known. */
static void item_end_source(bytes_t *b, const tag_t *t) {
  if (t) {
    b_put(b, "\",\"", 3);
    json_cstr(b, sources[t->source]);
  }
  item_end(b);
}

static size_t buffer_bytes(duk_hbuffer *h) {
  size_t size = DUK_HBUFFER_GET_SIZE(h);
  if (DUK_HBUFFER_HAS_EXTERNAL(h)) return sizeof(duk_hbuffer_external);
  if (DUK_HBUFFER_HAS_DYNAMIC(h)) return sizeof(duk_hbuffer_dynamic) + size;
  return sizeof(duk_hbuffer_fixed) + size;
}

/* A dynamic buffer's data is a block of its own. */
static size_t buffer_blocks(duk_hbuffer *h) {
  return DUK_HBUFFER_HAS_DYNAMIC(h) && !DUK_HBUFFER_HAS_EXTERNAL(h) && DUK_HBUFFER_GET_SIZE(h) > 0 ? 2 : 1;
}

static size_t object_struct_size(duk_hobject *o) {
  if (DUK_HOBJECT_IS_ARRAY(o)) return sizeof(duk_harray);
  if (DUK_HOBJECT_IS_COMPFUNC(o)) return sizeof(duk_hcompfunc);
  if (DUK_HOBJECT_IS_NATFUNC(o)) return sizeof(duk_hnatfunc);
  if (DUK_HOBJECT_IS_BOUNDFUNC(o)) return sizeof(duk_hboundfunc);
  if (DUK_HOBJECT_IS_THREAD(o)) return sizeof(duk_hthread);
  if (DUK_HOBJECT_IS_DECENV(o)) return sizeof(duk_hdecenv);
  if (DUK_HOBJECT_IS_OBJENV(o)) return sizeof(duk_hobjenv);
#if defined(DUK_USE_BUFFEROBJECT_SUPPORT)
  if (DUK_HOBJECT_IS_BUFOBJ(o)) return sizeof(duk_hbufobj);
#endif
#if defined(DUK_USE_ES6_PROXY)
  if (DUK_HOBJECT_IS_PROXY(o)) return sizeof(duk_hproxy);
#endif
  return sizeof(duk_hobject);
}

static void walk_object(bytes_t *b, duk_heap *heap, duk_hobject *o) {
  size_t bytes = object_struct_size(o) + DUK_HOBJECT_P_ALLOC_SIZE(o);
  size_t blocks = DUK_HOBJECT_P_ALLOC_SIZE(o) > 0 ? 2 : 1;
  duk_small_uint_t cls = DUK_HOBJECT_GET_CLASS_NUMBER(o);
  duk_hstring *cname = DUK_HEAP_GET_STRING(heap, DUK_HOBJECT_CLASS_NUMBER_TO_STRIDX(cls));

  if (DUK_HOBJECT_IS_COMPFUNC(o)) {
    duk_hcompfunc *f = (duk_hcompfunc *) o;
    duk_hbuffer_fixed *data = DUK_HCOMPFUNC_GET_DATA(heap, f);
    const tag_t *t = data ? tag_lookup(data) : NULL;
    item(b, K_FUNCTION, bytes, blocks, o);
    compiled_function(b, heap, f, t);
    item_end_source(b, t);
    if (data && !DUK_HEAPHDR_HAS_REACHABLE((duk_heaphdr *) data)) {
      DUK_HEAPHDR_SET_REACHABLE((duk_heaphdr *) data);
      item(b, K_CODE, buffer_bytes((duk_hbuffer *) data), buffer_blocks((duk_hbuffer *) data), data);
      compiled_function(b, heap, f, t);
      item_end_source(b, t);
    }
  } else if (DUK_HOBJECT_IS_NATFUNC(o)) {
    item(b, K_NATIVE, bytes, blocks, o);
    function_name(b, heap, o);
    item_end(b);
  } else if (DUK_HOBJECT_IS_THREAD(o)) {
    duk_hthread *t = (duk_hthread *) o;
    bytes += (size_t) ((uint8_t *) t->valstack_alloc_end - (uint8_t *) t->valstack);
    blocks++;
    for (duk_activation *a = t->callstack_curr; a; a = a->parent) {
      bytes += sizeof(duk_activation);
      blocks++;
      for (duk_catcher *c = a->cat; c; c = c->parent) {
        bytes += sizeof(duk_catcher);
        blocks++;
      }
    }
    item(b, K_THREAD, bytes, blocks, o);
    b_put(b, "value stack and call stack", 26);
    item_end(b);
  } else if (DUK_HOBJECT_IS_ENV(o)) {
    item(b, K_SCOPE, bytes, blocks, o);
    json_keys(b, heap, o);
    item_end(b);
  } else if (DUK_HOBJECT_IS_ARRAY(o)) {
    char tmp[48];
    item(b, K_ARRAY, bytes, blocks, o);
    snprintf(tmp, sizeof(tmp), "length %lu", (unsigned long) ((duk_harray *) o)->length);
    json_cstr(b, tmp);
    item_end(b);
#if defined(DUK_USE_BUFFEROBJECT_SUPPORT)
  } else if (DUK_HOBJECT_IS_BUFOBJ(o)) {
    char tmp[64];
    duk_hbufobj *bo = (duk_hbufobj *) o;
    /* The data counts with the first view that refers to it (most often its only one). */
    duk_hbuffer *data = bo->buf;
    if (data && !DUK_HEAPHDR_HAS_REACHABLE((duk_heaphdr *) data)) {
      DUK_HEAPHDR_SET_REACHABLE((duk_heaphdr *) data);
      bytes += buffer_bytes(data);
      blocks += buffer_blocks(data);
    }
    item(b, K_BUFFER, bytes, blocks, o);
    json_hstring(b, cname, DESC_MAX);
    snprintf(tmp, sizeof(tmp), "(%lu)", (unsigned long) (bo->length >> bo->shift)); /* length is in bytes */
    json_cstr(b, tmp);
    item_end(b);
#endif
  } else {
    item(b, K_OBJECT, bytes, blocks, o);
    json_hstring(b, cname, DESC_MAX);
    if (cls == DUK_HOBJECT_CLASS_OBJECT) {
      b_u8(b, ' ');
      json_keys(b, heap, o);
    }
    item_end(b);
  }
}

static void walk_buffer(bytes_t *b, duk_hbuffer *h) {
  if (DUK_HEAPHDR_HAS_REACHABLE((duk_heaphdr *) h)) { /* code or a view's data, already counted */
    DUK_HEAPHDR_CLEAR_REACHABLE((duk_heaphdr *) h);
    return;
  }
  size_t size = DUK_HBUFFER_GET_SIZE(h);
  char tmp[48];
  item(b, K_BUFFER, buffer_bytes(h), buffer_blocks(h), h);
  snprintf(tmp, sizeof(tmp), "data %lu bytes", (unsigned long) size);
  json_cstr(b, tmp);
  item_end(b);
}

EXPORT char *engine_heap_walk(void) {
  duk_heap *heap = ((duk_hthread *) ctx)->heap;
  bytes_t b = {0};
  char tmp[64];
  tags_prune(heap);
  int n = snprintf(tmp, sizeof(tmp), "{\"live\":%.0f,\"blocks\":%.0f,\"items\":[", (double) st.live, (double) st.blocks);
  b_put(&b, tmp, (size_t) n);

  /* Objects first, so that code buffers are marked before the buffers are walked. */
  for (int pass = 0; pass < 2; pass++) {
    duk_heaphdr *lists[] = {
        heap->heap_allocated,
#if defined(DUK_USE_REFERENCE_COUNTING)
        heap->refzero_list,
#endif
#if defined(DUK_USE_FINALIZER_SUPPORT)
        heap->finalize_list,
#endif
    };
    for (size_t l = 0; l < sizeof(lists) / sizeof(lists[0]); l++) {
      for (duk_heaphdr *h = lists[l]; h; h = DUK_HEAPHDR_GET_NEXT(heap, h)) {
        int type = DUK_HEAPHDR_GET_TYPE(h);
        if (pass == 0 && type == DUK_HTYPE_OBJECT) walk_object(&b, heap, (duk_hobject *) h);
        if (pass == 1 && type == DUK_HTYPE_BUFFER) walk_buffer(&b, (duk_hbuffer *) h);
      }
    }
  }

  for (duk_uint32_t i = 0; i < heap->st_size; i++) {
    for (duk_hstring *s = heap->strtable[i]; s; s = s->hdr.h_next) {
      item(&b, K_STRING, sizeof(duk_hstring) + DUK_HSTRING_GET_BYTELEN(s) + 1, 1, s);
      json_hstring(&b, s, DESC_MAX);
      item_end(&b);
    }
  }
  b_put(&b, "]}", 3); /* includes the terminating NUL */
  return (char *) b.data;
}

/* Engine layout as JSON: struct sizes and the options that change them. */
EXPORT const char *engine_layout(void) {
  static char buf[1024];
#if defined(DUK_USE_PACKED_TVAL)
  const int packed = 1;
#else
  const int packed = 0;
#endif
  snprintf(buf, sizeof(buf),
           "{\"duktape\":%ld,\"packedTval\":%s,\"ptr\":%d,\"tval\":%d,\"propvalue\":%d,"
           "\"hstring\":%d,\"hobject\":%d,\"harray\":%d,\"hcompfunc\":%d,\"hnatfunc\":%d,\"hdecenv\":%d,"
           "\"hbufobj\":%d,\"hbufferFixed\":%d,\"hthread\":%d,\"activation\":%d,\"heap\":%d}",
           (long) DUK_VERSION, packed ? "true" : "false", (int) sizeof(void *), (int) sizeof(duk_tval),
           (int) sizeof(duk_propvalue), (int) sizeof(duk_hstring), (int) sizeof(duk_hobject),
           (int) sizeof(duk_harray), (int) sizeof(duk_hcompfunc), (int) sizeof(duk_hnatfunc),
           (int) sizeof(duk_hdecenv), (int) sizeof(duk_hbufobj), (int) sizeof(duk_hbuffer_fixed),
           (int) sizeof(duk_hthread), (int) sizeof(duk_activation), (int) sizeof(duk_heap));
  return buf;
}
