// Apple's own glass (NSGlassEffectView, macOS 26) over MOSS's page, in MOSS's own window, so it is awake whenever that window is. The words
// and buttons of the message box stand over it in a small see-through window: Electron draws all web views of one window into one
// picture, so they can't be over the glass in the same one. The window server samples what lies under the glass, scrolling text included.
#import <AppKit/AppKit.h>
#import <QuartzCore/QuartzCore.h>
#import <objc/runtime.h>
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

// A press goes through the glass, and through what is drawn on it, to the page under it.
API_AVAILABLE(macos(26.0)) @interface MossGlass : NSGlassEffectView
@end
@implementation MossGlass
- (NSView *)hitTest:(NSPoint)point { return nil; }
@end
@interface MossGlassPicture : NSImageView
@end
@implementation MossGlassPicture
- (NSView *)hitTest:(NSPoint)point { return nil; }
@end

// place(window handle, x, y, width, height, radius, clear, shown, which, picture): a piece of glass in the window's own points, from its
// top left. picture: a PNG at two pixels a point, 10 points wider than the glass on every side, drawn on it; empty keeps the one there is.
static const CGFloat ROOM = 10;
static napi_value Place(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    napi_value a[10], out = nullptr;
    size_t n = 10, len = 0, size = 0;
    void *raw = nullptr, *png = nullptr;
    double d[8] = {0};
    NSString *said = @"bad call";
    if (!napi_get_cb_info(env, info, &n, a, nullptr, nullptr) && n == 10 && !napi_get_buffer_info(env, a[0], &raw, &len) && len == sizeof(void *) && !napi_get_buffer_info(env, a[9], &png, &size)) {
      for (int i = 0; i < 8; i++) napi_get_value_double(env, a[i + 1], &d[i]);
      NSView *root = (__bridge NSView *)*(void **)raw;
      if (@available(macOS 26.0, *)) {
        static NSMutableDictionary<NSNumber *, NSArray *> *all;
        if (!all) all = [NSMutableDictionary new];
        NSArray *piece = all[@(d[7])];
        if (!piece) {
          MossGlass *made = [MossGlass new];
          made.contentView = [NSView new];
          MossGlassPicture *over = [MossGlassPicture new];
          over.imageScaling = NSImageScaleNone;
          all[@(d[7])] = piece = @[made, over];
        }
        MossGlass *glass = piece[0];
        MossGlassPicture *over = piece[1];
        [CATransaction begin];
        [CATransaction setDisableActions:YES];
        glass.frame = NSMakeRect(d[0], root.isFlipped ? d[1] : root.bounds.size.height - d[1] - d[3], d[2], d[3]);
        glass.cornerRadius = d[4];
        glass.style = d[5] > 0 ? NSGlassEffectViewStyleClear : NSGlassEffectViewStyleRegular;
        glass.hidden = over.hidden = d[6] == 0;
        over.frame = NSInsetRect(glass.frame, -ROOM, -ROOM);
        if (size > 0) {
          NSImage *image = [[NSImage alloc] initWithData:[NSData dataWithBytes:png length:size]];
          image.size = NSMakeSize(image.representations.firstObject.pixelsWide / 2.0, image.representations.firstObject.pixelsHigh / 2.0);
          over.image = image;
        }
        if (glass.superview != root) { [root addSubview:glass]; [root addSubview:over]; }
        [CATransaction commit];
        said = [NSString stringWithFormat:@"glass in %@ key %d main %d, a press meets %@", root.window.className, root.window.isKeyWindow, root.window.isMainWindow,
          [root hitTest:[root convertPoint:NSMakePoint(NSMidX(glass.frame), NSMidY(glass.frame)) toView:root.superview]].className];
      } else said = @"needs macOS 26";
    }
    napi_create_string_utf8(env, said.UTF8String, SIZE_MAX, &out);
    return out;
  }
}
// second(window handle): the small window takes the keyboard but never becomes the main one, so MOSS's window, and the glass in it, stays awake.
static const char mark = 0;
static BOOL (*was)(id, SEL);
static BOOL mayBeMain(id window, SEL sel) { return objc_getAssociatedObject(window, &mark) == nil && was(window, sel); }
static napi_value Second(napi_env env, napi_callback_info info) {
  napi_value a[1], out = nullptr;
  size_t n = 1, len = 0;
  void *raw = nullptr;
  if (!napi_get_cb_info(env, info, &n, a, nullptr, nullptr) && n == 1 && !napi_get_buffer_info(env, a[0], &raw, &len) && len == sizeof(void *)) {
    NSWindow *window = ((__bridge NSView *)*(void **)raw).window;
    objc_setAssociatedObject(window, &mark, @YES, OBJC_ASSOCIATION_RETAIN);
    if (!was) {
      SEL sel = @selector(canBecomeMainWindow);
      Method m = class_getInstanceMethod(window.class, sel);
      was = (BOOL (*)(id, SEL))method_getImplementation(m);
      class_replaceMethod(window.class, sel, (IMP)mayBeMain, method_getTypeEncoding(m));
    }
  }
  napi_create_string_utf8(env, "ok", SIZE_MAX, &out);
  return out;
}
extern "C" __attribute__((visibility("default"))) napi_value napi_register_module_v1(napi_env env, napi_value) {
  napi_value f = nullptr;
  napi_create_function(env, "place", SIZE_MAX, [](napi_env e, napi_callback_info i) -> napi_value {
    napi_value a[1];
    size_t n = 1;
    napi_get_cb_info(e, i, &n, a, nullptr, nullptr);
    return n == 1 ? Second(e, i) : Place(e, i);
  }, nullptr, &f);
  return f;
}
