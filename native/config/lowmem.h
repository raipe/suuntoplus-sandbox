/* Low-memory overrides, spliced into duk_config.h at its __OVERRIDE_DEFINES__ marker.
 * Taken from Duktape 2.7.0's config/examples/low_memory.yaml plus its commented-out
 * 16-bit field options. Options that add or remove built-in objects (ES6, Proxy, ...)
 * are left alone: they need configure.py and only change the engine baseline.
 */
#define DUK_USE_PREFER_SIZE
#define DUK_USE_EXEC_PREFER_SIZE
#undef DUK_USE_FAST_REFCOUNT_DEFAULT
#undef DUK_USE_AUGMENT_ERROR_CREATE
#undef DUK_USE_AUGMENT_ERROR_THROW
#undef DUK_USE_ERRCREATE
#undef DUK_USE_ERRTHROW
#undef DUK_USE_TRACEBACKS
#undef DUK_USE_VERBOSE_ERRORS
#define DUK_USE_PARANOID_ERRORS
#undef DUK_USE_VERBOSE_EXECUTOR_ERRORS
#undef DUK_USE_DEBUGGER_SUPPORT
#undef DUK_USE_PC2LINE
#undef DUK_USE_LEXER_SLIDING_WINDOW
#undef DUK_USE_JSON_STRINGIFY_FASTPATH
#undef DUK_USE_JSON_QUOTESTRING_FASTPATH
#undef DUK_USE_JSON_DECSTRING_FASTPATH
#undef DUK_USE_JSON_DECNUMBER_FASTPATH
#undef DUK_USE_JSON_EATWHITE_FASTPATH
#undef DUK_USE_ARRAY_PROP_FASTPATH
#undef DUK_USE_ARRAY_FASTPATH
#undef DUK_USE_BYTECODE_DUMP_SUPPORT
#define DUK_USE_LIGHTFUNC_BUILTINS

/* Value stack without slack. */
#undef DUK_USE_VALSTACK_GROW_SHIFT
#undef DUK_USE_VALSTACK_SHRINK_CHECK_SHIFT
#undef DUK_USE_VALSTACK_SHRINK_SLACK_SHIFT

/* Fixed 128-entry string table. */
#undef DUK_USE_STRTAB_MINSIZE
#define DUK_USE_STRTAB_MINSIZE 128
#undef DUK_USE_STRTAB_MAXSIZE
#define DUK_USE_STRTAB_MAXSIZE 128
#undef DUK_USE_STRTAB_SHRINK_LIMIT
#define DUK_USE_STRTAB_SHRINK_LIMIT 0
#undef DUK_USE_STRTAB_GROW_LIMIT
#define DUK_USE_STRTAB_GROW_LIMIT 65536
#undef DUK_USE_STRTAB_RESIZE_CHECK_MASK
#define DUK_USE_STRTAB_RESIZE_CHECK_MASK 255

#undef DUK_USE_LITCACHE_SIZE
#undef DUK_USE_HSTRING_ARRIDX
#undef DUK_USE_CACHE_ACTIVATION
#undef DUK_USE_CACHE_CATCHER
#undef DUK_USE_FUNC_FILENAME_PROPERTY

/* 16-bit header fields. */
#define DUK_USE_REFCOUNT16
#undef DUK_USE_REFCOUNT32
#define DUK_USE_STRHASH16
#define DUK_USE_STRLEN16
#define DUK_USE_BUFLEN16
#define DUK_USE_OBJSIZES16
#undef DUK_USE_HSTRING_CLEN
#define DUK_USE_HSTRING_LAZY_CLEN
#undef DUK_USE_HOBJECT_HASH_PART

/* 16-bit heap pointers (pointer compression). On the watch a Uint8Array(1024)'s data asks for 1,036
 * bytes: a 12-byte buffer header, which is what 16-bit pointers with 4-byte alignment (below) give
 * (flags 4, refcount 2, next 2, prev 2, padded to 12). A pointer is its offset from eng_ptr_base divided by 4, 0 is NULL; engine.c
 * keeps the heap in a 256 KB arena so that every block can be addressed. */
#define DUK_USE_HEAPPTR16
extern char *eng_ptr_base;
static inline duk_uint16_t eng_enc16(void *p) {
  return p == NULL ? 0 : (duk_uint16_t) ((duk_size_t) ((char *) p - eng_ptr_base) >> 2);
}
static inline void *eng_dec16(duk_uint16_t v) { return v == 0 ? NULL : (void *) (eng_ptr_base + ((duk_size_t) v << 2)); }
#define DUK_USE_HEAPPTR_ENC16(ud, p) eng_enc16((void *) (p))
#define DUK_USE_HEAPPTR_DEC16(ud, x) eng_dec16((x))

/* 4-byte alignment: with 8, the buffer header above pads to 16 bytes. */
#undef DUK_USE_ALIGN_BY
#define DUK_USE_ALIGN_BY 4

/* At most 96 calls on the call stack (natives included), as on the watch: its Duktape 2.1.1 keeps them
 * in one array of 40-byte entries, grown 8 at a time, which the 4,096-byte block limit stops at 96. */
#undef DUK_USE_CALLSTACK_LIMIT
#define DUK_USE_CALLSTACK_LIMIT 96
