// A native MapKit window for a user-opened set of places. No web token,
// page scripting, current-location access or transfer of the conversation.
#import <AppKit/AppKit.h>
#import <MapKit/MapKit.h>
extern "C" {
typedef struct napi_env__ *napi_env;
typedef struct napi_value__ *napi_value;
typedef struct napi_callback_info__ *napi_callback_info;
typedef napi_value (*napi_callback)(napi_env, napi_callback_info);
int napi_get_cb_info(napi_env, napi_callback_info, size_t *, napi_value *, napi_value *, void **);
int napi_get_value_string_utf8(napi_env, napi_value, char *, size_t, size_t *);
int napi_get_boolean(napi_env, bool, napi_value *);
int napi_create_function(napi_env, const char *, size_t, napi_callback, void *, napi_value *);
}

static bool present(NSArray *places) {
  if (![NSThread isMainThread] || ![places isKindOfClass:NSArray.class] || !places.count || places.count > 8) return false;
  NSMutableArray<MKPointAnnotation *> *pins = [NSMutableArray array];
  for (NSDictionary *row in places) {
    if (![row isKindOfClass:NSDictionary.class] || ![row[@"title"] isKindOfClass:NSString.class] ||
        ![row[@"lat"] isKindOfClass:NSNumber.class] || ![row[@"lon"] isKindOfClass:NSNumber.class]) return false;
    MKPointAnnotation *pin = [MKPointAnnotation new];
    pin.coordinate = CLLocationCoordinate2DMake([row[@"lat"] doubleValue], [row[@"lon"] doubleValue]);
    if (!CLLocationCoordinate2DIsValid(pin.coordinate)) return false;
    pin.title = row[@"title"];
    [pins addObject:pin];
  }
  static NSWindow *window;
  if (!window) {
    window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0,0,780,520)
      styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskResizable | NSWindowStyleMaskMiniaturizable
      backing:NSBackingStoreBuffered defer:NO];
    window.releasedWhenClosed = NO;
    window.title = @"Places";
    window.contentMinSize = NSMakeSize(360,300);
    [window center];
    [NSNotificationCenter.defaultCenter addObserverForName:NSWindowWillCloseNotification object:window queue:nil
      usingBlock:^(NSNotification *note) { window.contentView = nil; }];
  }
  MKMapView *map = [[MKMapView alloc] initWithFrame:window.contentView.bounds];
  map.showsZoomControls = YES;
  window.contentView = map;
  [window makeKeyAndOrderFront:nil];
  [map showAnnotations:pins animated:NO];
  if (pins.count == 1) [map setRegion:MKCoordinateRegionMakeWithDistance(pins.firstObject.coordinate, 1200, 1200) animated:NO];
  return true;
}

static napi_value Show(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    napi_value value = nullptr, result = nullptr;
    size_t count = 1, len = 0;
    char data[16384];
    bool shown = false;
    if (!napi_get_cb_info(env, info, &count, &value, nullptr, nullptr) && count == 1 &&
        !napi_get_value_string_utf8(env, value, data, sizeof(data), &len)) {
      shown = present([NSJSONSerialization JSONObjectWithData:[NSData dataWithBytes:data length:len] options:0 error:nil]);
    }
    napi_get_boolean(env, shown, &result);
    return result;
  }
}

extern "C" __attribute__((visibility("default"))) napi_value napi_register_module_v1(napi_env env, napi_value exports) {
  napi_value show = nullptr;
  napi_create_function(env, "show", 4, Show, nullptr, &show);
  return show;
}
