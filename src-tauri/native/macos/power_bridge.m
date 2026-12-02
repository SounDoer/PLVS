#import <AppKit/AppKit.h>

// Reports system sleep and wake to the capture stall watch. NSWorkspace posts WillSleep as soon as
// sleep is requested, when Core Audio also stops IO, and DidWake once the machine is fully awake
// (not on a dark wake). Registering twice is a no-op.
void macos_power_observe(void (*will_sleep)(void), void (*did_wake)(void)) {
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    NSNotificationCenter *center = NSWorkspace.sharedWorkspace.notificationCenter;
    [center addObserverForName:NSWorkspaceWillSleepNotification
                        object:nil
                         queue:nil
                    usingBlock:^(NSNotification *note) {
                      (void)note;
                      will_sleep();
                    }];
    [center addObserverForName:NSWorkspaceDidWakeNotification
                        object:nil
                         queue:nil
                    usingBlock:^(NSNotification *note) {
                      (void)note;
                      did_wake();
                    }];
  });
}
