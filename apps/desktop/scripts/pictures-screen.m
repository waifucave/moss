// Gives a GitHub-hosted Mac a screen of a laptop's size (1512 x 982 points at scale 2) and makes it the main one, for full-window-probe.ts: its own
// screen has 1024 x 768 points at scale 1. The classes are the system's own but in no public header, so this is a runner's tool and never shipped.
// It says READY, and the screen is there until it ends.
#import <Cocoa/Cocoa.h>
@interface CGVirtualDisplayDescriptor : NSObject
@property(retain) dispatch_queue_t queue;
@property(retain) NSString *name;
@property unsigned int maxPixelsWide, maxPixelsHigh, productID, vendorID, serialNum;
@property CGSize sizeInMillimeters;
@end
@interface CGVirtualDisplayMode : NSObject
- (instancetype)initWithWidth:(unsigned)w height:(unsigned)h refreshRate:(double)r;
@end
@interface CGVirtualDisplaySettings : NSObject
@property unsigned int hiDPI;
@property(retain) NSArray *modes;
@end
@interface CGVirtualDisplay : NSObject
- (instancetype)initWithDescriptor:(id)d;
- (BOOL)applySettings:(id)s;
@property(readonly) unsigned int displayID;
@end
static void pause_for(double s) { [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:s]]; }
int main(void) { @autoreleasepool {
  if (strcmp(getenv("RUNNER_ENVIRONMENT") ?: "", "github-hosted") != 0) { fprintf(stderr, "a GitHub-hosted runner only\n"); return 2; }
  [NSApplication sharedApplication];
  CGVirtualDisplayDescriptor *d = [NSClassFromString(@"CGVirtualDisplayDescriptor") new];
  d.queue = dispatch_get_main_queue(); d.name = @"Pictures"; d.maxPixelsWide = 3024; d.maxPixelsHigh = 1964;
  d.sizeInMillimeters = CGSizeMake(302, 196); d.productID = 0x1234; d.vendorID = 0x3456; d.serialNum = 1;
  CGVirtualDisplay *screen = [[NSClassFromString(@"CGVirtualDisplay") alloc] initWithDescriptor:d];
  CGVirtualDisplaySettings *s = [NSClassFromString(@"CGVirtualDisplaySettings") new];
  s.hiDPI = 1; s.modes = @[[[NSClassFromString(@"CGVirtualDisplayMode") alloc] initWithWidth:1512 height:982 refreshRate:60]];
  if (![screen applySettings:s]) { fprintf(stderr, "the screen wasn't made\n"); return 1; }
  pause_for(3);
  CGDisplayConfigRef change; CGBeginDisplayConfiguration(&change);
  uint32_t n = 0; CGDirectDisplayID all[8]; CGGetOnlineDisplayList(8, all, &n);
  for (uint32_t i = 0; i < n; i++) if (all[i] != screen.displayID) CGConfigureDisplayOrigin(change, all[i], 1512, 0);
  CGConfigureDisplayOrigin(change, screen.displayID, 0, 0);
  CGCompleteDisplayConfiguration(change, kCGConfigureForSession);
  pause_for(3);
  for (NSScreen *x in NSScreen.screens) printf("screen %s at scale %.0f, %s\n", NSStringFromRect(x.frame).UTF8String, x.backingScaleFactor, x.localizedName.UTF8String);
  printf("READY\n"); fflush(stdout);
  [NSRunLoop.mainRunLoop run];
} return 0; }
