#import <AppKit/AppKit.h>

// Whether another app's ordinary window lies over this one, or this one is on another Space.
// Reads window order and bounds only, which need no Screen Recording permission. Menus, panels
// and floating windows sit on other layers and do not count: raising PLVS would not clear them.
// Callers run this on the main thread.
bool plvs_macos_window_is_covered(void *raw, double min_overlap) {
  NSWindow *window = (__bridge NSWindow *)raw;
  CFArrayRef raw_list = CGWindowListCopyWindowInfo(
      kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID);
  if (!raw_list) return false;
  // Front to back.
  NSArray<NSDictionary *> *list = CFBridgingRelease(raw_list);
  NSUInteger own = [list indexOfObjectPassingTest:^BOOL(NSDictionary *entry, NSUInteger i, BOOL *stop) {
    (void)i;
    (void)stop;
    return [entry[(id)kCGWindowNumber] integerValue] == window.windowNumber;
  }];
  if (own == NSNotFound) return true;
  CGRect bounds = CGRectZero;
  CGRectMakeWithDictionaryRepresentation(
      (__bridge CFDictionaryRef)list[own][(id)kCGWindowBounds], &bounds);
  pid_t process = NSProcessInfo.processInfo.processIdentifier;
  for (NSUInteger i = 0; i < own; i++) {
    NSDictionary *entry = list[i];
    if ([entry[(id)kCGWindowLayer] integerValue] != kCGNormalWindowLevel) continue;
    if ([entry[(id)kCGWindowOwnerPID] intValue] == process) continue;
    if ([entry[(id)kCGWindowAlpha] doubleValue] <= 0) continue;
    CGRect other = CGRectZero;
    CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)entry[(id)kCGWindowBounds],
                                           &other);
    CGRect overlap = CGRectIntersection(bounds, other);
    if (!CGRectIsNull(overlap) && overlap.size.width >= min_overlap &&
        overlap.size.height >= min_overlap) {
      return true;
    }
  }
  return false;
}
