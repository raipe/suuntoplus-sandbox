/* spjs.c: one Duktape heap behind a counting allocator.
 *
 * Built to wasm32 with Emscripten (the tool) or natively with a C compiler (for comparison).
 * Duktape is included as source so that internal struct sizes can be reported.
 *
 * Every allocation carries a small header that stores the requested size. "live" is the sum
 * of requested sizes, so allocator overhead is excluded and the number is the same whichever
 * malloc sits underneath.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "duktape.c"

#if defined(__EMSCRIPTEN__)
#include <emscripten.h>
#define EXPORT EMSCRIPTEN_KEEPALIVE
#else
#define EXPORT
#endif

typedef union {
  size_t size;
  double align; /* keeps the payload 8-byte aligned */
} blk_hdr;

static struct {
  size_t live, peak, blocks, allocs, total, max_req, limit, refused;
} st;

static duk_context *ctx;
static char err_buf[512];

static void note_grow(size_t new_live, size_t req) {
  st.live = new_live;
  if (st.live > st.peak) st.peak = st.live;
  if (req > st.max_req) st.max_req = req;
  st.allocs++;
}

static void *spjs_alloc(void *ud, duk_size_t size) {
  (void) ud;
  if (size == 0) return NULL;
  if (st.limit && st.live + size > st.limit) { st.refused++; return NULL; }
  blk_hdr *h = (blk_hdr *) malloc(sizeof(blk_hdr) + size);
  if (!h) return NULL;
  h->size = size;
  st.blocks++;
  st.total += size;
  note_grow(st.live + size, size);
  return h + 1;
}

static void spjs_free(void *ud, void *ptr) {
  (void) ud;
  if (!ptr) return;
  blk_hdr *h = ((blk_hdr *) ptr) - 1;
  st.live -= h->size;
  st.blocks--;
  free(h);
}

static void *spjs_realloc(void *ud, void *ptr, duk_size_t size) {
  if (!ptr) return spjs_alloc(ud, size);
  if (size == 0) { spjs_free(ud, ptr); return NULL; }
  blk_hdr *h = ((blk_hdr *) ptr) - 1;
  size_t old = h->size;
  if (size > old && st.limit && st.live - old + size > st.limit) { st.refused++; return NULL; }
  blk_hdr *n = (blk_hdr *) realloc(h, sizeof(blk_hdr) + size);
  if (!n) return NULL;
  n->size = size;
  if (size > old) {
    st.total += size - old;
    note_grow(st.live - old + size, size);
  } else {
    st.live = st.live - old + size;
  }
  return n + 1;
}

static void spjs_fatal(void *ud, const char *msg) {
  (void) ud;
  fprintf(stderr, "duktape fatal: %s\n", msg ? msg : "(null)");
  abort();
}

/* ---- natives visible to scripts ---- */

static duk_ret_t js_print(duk_context *c) {
  duk_idx_t n = duk_get_top(c);
  for (duk_idx_t i = 0; i < n; i++) {
    if (i) fputc(' ', stdout);
    fputs(duk_safe_to_string(c, i), stdout);
  }
  fputc('\n', stdout);
  fflush(stdout);
  return 0;
}

static duk_ret_t js_mem_live(duk_context *c) { duk_push_number(c, (double) st.live); return 1; }
static duk_ret_t js_mem_peak(duk_context *c) { duk_push_number(c, (double) st.peak); return 1; }
static duk_ret_t js_mem_reset_peak(duk_context *c) { (void) c; st.peak = st.live; return 0; }
static duk_ret_t js_mem_gc(duk_context *c) { duk_gc(c, 0); duk_gc(c, 0); return 0; }

static void register_natives(void) {
  duk_push_c_function(ctx, js_print, DUK_VARARGS);
  duk_put_global_string(ctx, "print");

  duk_push_object(ctx);
  duk_push_c_function(ctx, js_mem_live, 0);       duk_put_prop_string(ctx, -2, "live");
  duk_push_c_function(ctx, js_mem_peak, 0);       duk_put_prop_string(ctx, -2, "peak");
  duk_push_c_function(ctx, js_mem_reset_peak, 0); duk_put_prop_string(ctx, -2, "resetPeak");
  duk_push_c_function(ctx, js_mem_gc, 0);         duk_put_prop_string(ctx, -2, "gc");
  duk_put_global_string(ctx, "Mem");
}

/* ---- host API ---- */

EXPORT int spjs_init(double limit) {
  memset(&st, 0, sizeof(st));
  ctx = duk_create_heap(spjs_alloc, spjs_realloc, spjs_free, NULL, spjs_fatal);
  if (!ctx) return 1;
  register_natives();
  duk_gc(ctx, 0);
  duk_gc(ctx, 0);
  st.limit = (size_t) limit;
  st.peak = st.live;
  return 0;
}

EXPORT void spjs_destroy(void) {
  if (ctx) duk_destroy_heap(ctx);
  ctx = NULL;
}

/* Compiles and runs a script straight from a C buffer, so the source text never becomes a JS string. */
EXPORT int spjs_eval(const char *src, int len, const char *name) {
  duk_push_string(ctx, name);
  if (duk_pcompile_lstring_filename(ctx, 0, src, (duk_size_t) len) != 0 || duk_pcall(ctx, 0) != 0) {
    snprintf(err_buf, sizeof(err_buf), "%s", duk_safe_to_string(ctx, -1));
    duk_pop(ctx);
    return 1;
  }
  duk_pop(ctx);
  return 0;
}

EXPORT const char *spjs_error(void) { return err_buf; }

EXPORT void spjs_gc(void) { duk_gc(ctx, 0); duk_gc(ctx, 0); }
EXPORT void spjs_reset_peak(void) { st.peak = st.live; st.max_req = 0; }
EXPORT void spjs_set_limit(double limit) { st.limit = (size_t) limit; }

/* 0 live, 1 peak, 2 blocks, 3 allocs, 4 total, 5 max_req, 6 refused */
EXPORT double spjs_stat(int which) {
  switch (which) {
    case 0: return (double) st.live;
    case 1: return (double) st.peak;
    case 2: return (double) st.blocks;
    case 3: return (double) st.allocs;
    case 4: return (double) st.total;
    case 5: return (double) st.max_req;
    case 6: return (double) st.refused;
  }
  return -1;
}

/* Engine layout as JSON: struct sizes and the options that change them. */
EXPORT const char *spjs_layout(void) {
  static char buf[1024];
#if defined(DUK_USE_PACKED_TVAL)
  const int packed = 1;
#else
  const int packed = 0;
#endif
#if defined(DUK_USE_PC2LINE)
  const int pc2line = 1;
#else
  const int pc2line = 0;
#endif
  snprintf(buf, sizeof(buf),
           "{\"arch\":\"%s\",\"packedTval\":%d,\"pc2line\":%d,\"ptr\":%d,\"tval\":%d,\"propvalue\":%d,"
           "\"hstring\":%d,\"hobject\":%d,\"harray\":%d,\"hcompfunc\":%d,\"hnatfunc\":%d,\"hdecenv\":%d,"
           "\"hbufobj\":%d,\"hbufferFixed\":%d,\"hthread\":%d,\"activation\":%d,\"heap\":%d,\"blkHdr\":%d}",
           DUK_USE_ARCH_STRING, packed, pc2line, (int) sizeof(void *), (int) sizeof(duk_tval),
           (int) sizeof(duk_propvalue), (int) sizeof(duk_hstring), (int) sizeof(duk_hobject),
           (int) sizeof(duk_harray), (int) sizeof(duk_hcompfunc), (int) sizeof(duk_hnatfunc),
           (int) sizeof(duk_hdecenv), (int) sizeof(duk_hbufobj), (int) sizeof(duk_hbuffer_fixed),
           (int) sizeof(duk_hthread), (int) sizeof(duk_activation), (int) sizeof(duk_heap),
           (int) sizeof(blk_hdr));
  return buf;
}

#if !defined(__EMSCRIPTEN__)
/* Native CLI with the same protocol as the wasm host: evaluate each file in turn, then GC and report. */
static char *read_file(const char *path, long *len) {
  FILE *f = fopen(path, "rb");
  if (!f) return NULL;
  fseek(f, 0, SEEK_END);
  *len = ftell(f);
  fseek(f, 0, SEEK_SET);
  char *b = (char *) malloc((size_t) *len + 1);
  if (fread(b, 1, (size_t) *len, f) != (size_t) *len) { fclose(f); free(b); return NULL; }
  b[*len] = 0;
  fclose(f);
  return b;
}

int main(int argc, char **argv) {
  static char report[16384];
  size_t n = 0;
  if (spjs_init(0) != 0) return 1;
  n += snprintf(report + n, sizeof(report) - n, "{\"layout\":%s,\"steps\":[{\"label\":\"engine\",\"live\":%zu,\"peak\":%zu}",
                spjs_layout(), st.live, st.peak);
  for (int i = 1; i < argc; i++) {
    long len;
    char *src = read_file(argv[i], &len);
    if (!src) { fprintf(stderr, "cannot read %s\n", argv[i]); return 1; }
    spjs_reset_peak();
    int rc = spjs_eval(src, (int) len, argv[i]);
    free(src);
    size_t peak = st.peak;
    spjs_gc();
    n += snprintf(report + n, sizeof(report) - n, ",{\"label\":\"%s\",\"live\":%zu,\"peak\":%zu,\"ok\":%s}",
                  argv[i], st.live, peak, rc ? "false" : "true");
    if (rc) fprintf(stderr, "%s: %s\n", argv[i], err_buf);
  }
  printf("%s]}\n", report);
  spjs_destroy();
  return 0;
}
#endif
