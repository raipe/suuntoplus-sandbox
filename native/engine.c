/* engine.c: one Duktape heap behind a counting allocator, driven from a JavaScript host.
 *
 * Built to wasm32 with Emscripten (scripts/build-wasm.mjs). Duktape is included as source so that
 * internal struct sizes (and later the heap walk) are available.
 *
 * Memory: every allocation carries a header with its requested size. "live" is the sum of requested
 * sizes, so the underlying malloc's overhead is excluded.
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
#include "duktape.c"
#include <emscripten.h>

#define EXPORT EMSCRIPTEN_KEEPALIVE

/* ------------------------------------------------------------------------------------------------
 * Counting allocator
 * --------------------------------------------------------------------------------------------- */

typedef union {
  size_t size;
  double align; /* keeps the payload 8-byte aligned */
} blk_hdr;

static struct {
  double live, peak, blocks, allocs, total, max_req, refused;
  size_t limit;
} st;

static void note_grow(size_t req) {
  if (st.live > st.peak) st.peak = st.live;
  if (req > st.max_req) st.max_req = (double) req;
  st.allocs++;
}

static void *eng_alloc(void *ud, duk_size_t size) {
  (void) ud;
  if (size == 0) return NULL;
  if (st.limit && st.live + size > st.limit) { st.refused++; return NULL; }
  blk_hdr *h = (blk_hdr *) malloc(sizeof(blk_hdr) + size);
  if (!h) return NULL;
  h->size = size;
  st.blocks++;
  st.total += size;
  st.live += size;
  note_grow(size);
  return h + 1;
}

static void eng_free(void *ud, void *ptr) {
  (void) ud;
  if (!ptr) return;
  blk_hdr *h = ((blk_hdr *) ptr) - 1;
  st.live -= h->size;
  st.blocks--;
  free(h);
}

static void *eng_realloc(void *ud, void *ptr, duk_size_t size) {
  if (!ptr) return eng_alloc(ud, size);
  if (size == 0) { eng_free(ud, ptr); return NULL; }
  blk_hdr *h = ((blk_hdr *) ptr) - 1;
  size_t old = h->size;
  if (size > old && st.limit && st.live - old + size > st.limit) { st.refused++; return NULL; }
  blk_hdr *n = (blk_hdr *) realloc(h, sizeof(blk_hdr) + size);
  if (!n) return NULL;
  n->size = size;
  st.live = st.live - old + size;
  if (size > old) {
    st.total += size - old;
    note_grow(size);
  }
  return n + 1;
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

static duk_context *ctx;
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
  int self; /* reference id, or -1 for undefined */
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

static duk_ret_t op_eval(duk_context *c, void *udata) {
  op_t *o = (op_t *) udata;
  /* Wrap in C memory, so the source never becomes a JS string. */
  const char *pre = "", *post = "";
  duk_uint_t flags = 0;
  if (o->kind == K_FUNCTION_BODY) { pre = "function(){"; post = "\n}"; flags = DUK_COMPILE_FUNCTION; }
  else if (o->kind == K_EXPRESSION) { pre = "("; post = "\n)"; flags = DUK_COMPILE_EVAL; }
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
  if (o->kind != K_FUNCTION_BODY) duk_call(c, 0); /* run the program / evaluate the expression */
  encode_result(c, o);
  return 0;
}

static duk_ret_t op_call(duk_context *c, void *udata) {
  op_t *o = (op_t *) udata;
  ref_push(c, o->fn);
  if (o->self >= 0) ref_push(c, (uint32_t) o->self);
  else duk_push_undefined(c);
  uint32_t n = 0;
  if (o->args.p < o->args.end) {
    n = rd_u32(c, &o->args);
    duk_require_stack(c, (duk_idx_t) n);
    for (uint32_t i = 0; i < n; i++) push_decoded(c, &o->args, 0);
  }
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

EXPORT int engine_init(double limit) {
  memset(&st, 0, sizeof(st));
  ctx = duk_create_heap(eng_alloc, eng_realloc, eng_free, NULL, eng_fatal);
  if (!ctx) return 1;
  free_count = 0;
  next_id = 1;
  if (duk_safe_call(ctx, init_refs, NULL, 0, 1) != DUK_EXEC_SUCCESS) return 2;
  duk_pop(ctx);
  duk_gc(ctx, 0);
  duk_gc(ctx, 0);
  st.limit = (size_t) limit;
  st.peak = st.live;
  st.max_req = 0;
  return 0;
}

EXPORT void engine_destroy(void) {
  if (ctx) duk_destroy_heap(ctx);
  ctx = NULL;
  free(free_ids);
  free_ids = NULL;
  free_cap = free_count = 0;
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

/* args: u32 count + encoded values (or len 0 for no arguments). self: reference id, or -1 for undefined. */
EXPORT uint8_t *engine_call(uint32_t fn, int self, const uint8_t *args, int len, int flags) {
  op_t o = {0};
  o.flags = flags;
  o.fn = fn;
  o.self = self;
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

EXPORT void engine_reset_peak(void) {
  st.peak = st.live;
  st.max_req = 0;
}

EXPORT void engine_set_limit(double limit) { st.limit = (size_t) limit; }

/* out[0..6]: live, peak, blocks, allocations, total allocated, largest request, refused. */
EXPORT void engine_stats(double *out) {
  out[0] = st.live;
  out[1] = st.peak;
  out[2] = st.blocks;
  out[3] = st.allocs;
  out[4] = st.total;
  out[5] = st.max_req;
  out[6] = st.refused;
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
