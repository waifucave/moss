// Apple's own glass (NSGlassEffectView, macOS 26) as the ground of a small see-through window that holds the message box's words and
// buttons and stands over MOSS's window. The window server samples what lies under it, the page's scrolling text included. Two web views
// of one window can't have it between them: Electron draws them all into one picture.
#import <AppKit/AppKit.h>
#import <QuartzCore/QuartzCore.h>
extern "C" {
typedef struct napi_env__ *napi_env;
typedef struct napi_value__ *napi_value;
typedef struct napi_callback_info__ *napi_callback_info;
typedef napi_value (*napi_callback)(napi_env, napi_callback_info);
int napi_get_cb_info(napi_env, napi_callback_info, size_t *, napi_value *, napi_value *, void **);
int napi_get_buffer_info(napi_env, napi_value, void **, size_t *);
int napi_get_value_double(napi_env, napi_value, double *);
int napi_create_string_utf8(napi_env, const char *, size_t, napi_value *);
int napi_create_function(napi_env, const char *, size_t, napi_callback, void *, napi_value *);
}

static NSString *tree(NSView *v, int depth) {
  NSMutableString *s = [NSMutableString stringWithFormat:@"%*s%@ %@ z%.0f %@\n", depth * 2, "", v.className, NSStringFromRect(v.frame), v.layer.zPosition, v.layer.superlayer.className];
  if (depth < 4) for (NSView *c in v.subviews) [s appendString:tree(c, depth + 1)];
  return s;
}
// place(window handle, radius, clear): glass over the whole of a see-through window, behind everything the page draws in it.
static napi_value Place(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    napi_value a[3], out = nullptr;
    size_t n = 3, len = 0;
    void *raw = nullptr;
    double radius = 0, clear = 0;
    NSString *said = @"bad call";
    if (!napi_get_cb_info(env, info, &n, a, nullptr, nullptr) && n == 3 && !napi_get_buffer_info(env, a[0], &raw, &len) && len == sizeof(void *)) {
      napi_get_value_double(env, a[1], &radius);
      napi_get_value_double(env, a[2], &clear);
      NSView *root = (__bridge NSView *)*(void **)raw;
      if (@available(macOS 26.0, *)) {
        static NSGlassEffectView *glass;
        if (!glass) {
          glass = [NSGlassEffectView new];
          glass.contentView = [NSView new];
          glass.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
        }
        glass.frame = root.bounds;
        glass.cornerRadius = radius;
        glass.style = clear > 0 ? NSGlassEffectViewStyleClear : NSGlassEffectViewStyleRegular;
        if (glass.superview != root) [root addSubview:glass positioned:NSWindowBelow relativeTo:nil];
        said = tree(root, 0);
      } else said = @"needs macOS 26";
    }
    napi_create_string_utf8(env, said.UTF8String, SIZE_MAX, &out);
    return out;
  }
}
extern "C" __attribute__((visibility("default"))) napi_value napi_register_module_v1(napi_env env, napi_value) {
  napi_value f = nullptr;
  napi_create_function(env, "place", SIZE_MAX, Place, nullptr, &f);
  return f;
}
