// Reads and selects text at the cursor in the app in front, which Raycast can't do: it only hands
// over text that's already selected. Fix Spelling builds this on your Mac the first time it runs
// (see src/mac.ts). It uses the Accessibility access Raycast already has, and talks to nothing
// but the app in front.
//
//   text-at-cursor read auto           the selection or cursor, and the text around it
//   text-at-cursor select app 12 4     select 4 characters from position 12
//   text-at-cursor keys osL6 R1        press ⌥⇧← six times, then → once (o = ⌥, s = ⇧)
//   text-at-cursor type there          type some text over what's selected
//
// macOS doesn't count Raycast as the app in front while its window is open over another app, so
// `read` and `select` are told where to look: "app", "raycast", or "auto" for wherever you're typing.
//
// Prints a status and then its answer, separated by NUL characters. Positions count UTF-16 units,
// the way both macOS and JavaScript do.
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

static const CFIndex kAround = 300; // how much text to read on each side

static void print(NSArray<NSString *> *fields) {
  NSMutableArray<NSString *> *clean = [NSMutableArray array];
  for (NSString *field in fields) {
    [clean addObject:[field stringByReplacingOccurrencesOfString:@"\0" withString:@" "]];
  }
  NSString *line = [clean componentsJoinedByString:@"\0"];
  NSData *data = [line dataUsingEncoding:NSUTF8StringEncoding allowLossyConversion:YES];
  fwrite(data.bytes, 1, data.length, stdout);
}

// What the element says for an attribute, or nil.
static id attribute(AXUIElementRef element, CFStringRef name) {
  CFTypeRef value = NULL;
  if (AXUIElementCopyAttributeValue(element, name, &value) != kAXErrorSuccess) return nil;
  return CFBridgingRelease(value);
}

static NSString *textAttribute(AXUIElementRef element, CFStringRef name) {
  id value = attribute(element, name);
  return [value isKindOfClass:[NSString class]] ? value : nil;
}

// The text field (or whatever else has the keyboard) in an app.
static id focusedElementOf(pid_t pid) {
  if (pid <= 0) return nil;
  AXUIElementRef app = AXUIElementCreateApplication(pid);
  AXUIElementSetMessagingTimeout(app, 0.5);
  id focused = attribute(app, CFSTR("AXFocusedUIElement"));
  CFRelease(app);
  if (!focused || CFGetTypeID((__bridge CFTypeRef)focused) != AXUIElementGetTypeID()) return nil;
  AXUIElementSetMessagingTimeout((__bridge AXUIElementRef)focused, 0.5);
  return focused;
}

static BOOL readRange(AXUIElementRef element, CFRange *range) {
  id value = attribute(element, CFSTR("AXSelectedTextRange"));
  if (!value || CFGetTypeID((__bridge CFTypeRef)value) != AXValueGetTypeID()) return NO;
  if (!AXValueGetValue((__bridge AXValueRef)value, kAXValueCFRangeType, range)) return NO;
  return range->location >= 0 && range->length >= 0;
}

static BOOL isRaycast(NSRunningApplication *app) {
  return [app.bundleIdentifier hasPrefix:@"com.raycast"];
}

// Whether an app's window is in front of every other app's, and wide enough to be Raycast's search
// window rather than a note or a message. Windows are listed from front to back.
static BOOL hasSearchWindow(pid_t pid) {
  CGWindowListOption visible = kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements;
  NSArray *windows = CFBridgingRelease(CGWindowListCopyWindowInfo(visible, kCGNullWindowID));
  for (NSDictionary *window in windows) {
    NSDictionary *bounds = window[(__bridge NSString *)kCGWindowBounds];
    if ([window[(__bridge NSString *)kCGWindowOwnerPID] intValue] == pid) {
      if ([bounds[@"Width"] doubleValue] >= 700 && [bounds[@"Height"] doubleValue] >= 50) return YES;
    } else if ([window[(__bridge NSString *)kCGWindowLayer] intValue] == 0) {
      return NO; // an ordinary window of another app
    }
  }
  return NO;
}

// The text field with the keyboard among an app's windows, for when the app itself doesn't say.
static id focusedFieldInWindows(pid_t pid) {
  AXUIElementRef app = AXUIElementCreateApplication(pid);
  AXUIElementSetMessagingTimeout(app, 0.5);
  id windows = attribute(app, CFSTR("AXWindows"));
  CFRelease(app);
  if (![windows isKindOfClass:[NSArray class]]) return nil;
  NSMutableArray *queue = [NSMutableArray arrayWithArray:windows];
  for (NSUInteger i = 0; i < queue.count && i < 400; i++) {
    AXUIElementRef element = (__bridge AXUIElementRef)queue[i]; // kept alive by the queue
    CFRange range;
    id hasKeyboard = attribute(element, CFSTR("AXFocused"));
    if ([hasKeyboard isKindOfClass:[NSNumber class]] && [hasKeyboard boolValue] && readRange(element, &range)) return queue[i];
    id children = attribute(element, CFSTR("AXChildren"));
    if ([children isKindOfClass:[NSArray class]]) [queue addObjectsFromArray:children];
  }
  return nil;
}

// What has the keyboard in Raycast, if that's where you're typing. `open` says whether its search
// window is there, even when nothing in it can be read.
static id focusedInRaycast(BOOL *open) {
  *open = YES;
  AXUIElementRef everything = AXUIElementCreateSystemWide();
  id focused = attribute(everything, CFSTR("AXFocusedUIElement"));
  CFRelease(everything);
  pid_t pid = 0;
  if (focused && CFGetTypeID((__bridge CFTypeRef)focused) == AXUIElementGetTypeID() &&
      AXUIElementGetPid((__bridge AXUIElementRef)focused, &pid) == kAXErrorSuccess &&
      isRaycast([NSRunningApplication runningApplicationWithProcessIdentifier:pid])) return focused;
  for (NSRunningApplication *app in NSWorkspace.sharedWorkspace.runningApplications) {
    if (!isRaycast(app) || !hasSearchWindow(app.processIdentifier)) continue;
    focused = nil;
    for (int i = 0; i < 4; i++) { // a window drawn as a web page only describes itself once it's been asked
      if (i) usleep(60 * 1000);
      CFRange range;
      focused = focusedElementOf(app.processIdentifier);
      if (focused && readRange((__bridge AXUIElementRef)focused, &range)) return focused;
      id field = focusedFieldInWindows(app.processIdentifier);
      if (field) return field;
    }
    return focused;
  }
  *open = NO;
  return nil;
}

// What has the keyboard in a place, and which place "auto" turned out to be.
static id focusedElement(NSString *__strong *place) {
  if (![*place isEqualToString:@"app"]) {
    BOOL open;
    id focused = focusedInRaycast(&open);
    if (open || [*place isEqualToString:@"raycast"]) {
      *place = @"raycast";
      return focused;
    }
    *place = @"app";
  }
  return focusedElementOf(NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier);
}

// The text in a range: asked for directly, or else cut out of the element's whole text.
static NSString *textInRange(AXUIElementRef element, CFRange range, NSString *whole) {
  if (range.length <= 0) return @"";
  AXValueRef wanted = AXValueCreate(kAXValueCFRangeType, &range);
  CFTypeRef found = NULL;
  AXError error = AXUIElementCopyParameterizedAttributeValue(element, CFSTR("AXStringForRange"), wanted, &found);
  CFRelease(wanted);
  id text = error == kAXErrorSuccess ? CFBridgingRelease(found) : nil;
  if ([text isKindOfClass:[NSString class]] && [text length] == (NSUInteger)range.length) return text;
  if (whole && (NSUInteger)(range.location + range.length) <= whole.length) {
    return [whole substringWithRange:NSMakeRange(range.location, range.length)];
  }
  return nil;
}

static void readText(NSString *place) {
  __attribute__((objc_precise_lifetime)) id focused = focusedElement(&place); // kept alive for `element`
  AXUIElementRef element = (__bridge AXUIElementRef)focused;
  if (!focused) return print(@[ @"none", place, @"" ]);
  NSString *role = textAttribute(element, CFSTR("AXRole")) ?: @"";
  if ([textAttribute(element, CFSTR("AXSubrole")) isEqualToString:@"AXSecureTextField"]) return print(@[ @"secure", place ]);

  CFRange range;
  if (!readRange(element, &range)) return print(@[ @"none", place, role ]);
  NSString *whole = textAttribute(element, CFSTR("AXValue"));
  id count = attribute(element, CFSTR("AXNumberOfCharacters"));
  CFIndex total = [count isKindOfClass:[NSNumber class]] ? [count integerValue] : (CFIndex)whole.length;
  CFIndex end = range.location + range.length;
  if (end > total) return print(@[ @"none", place, role ]);

  CFIndex from = MAX(0, range.location - kAround);
  NSString *before = textInRange(element, CFRangeMake(from, range.location - from), whole);
  NSString *selected = textInRange(element, range, whole);
  NSString *after = textInRange(element, CFRangeMake(end, MIN(kAround, total - end)), whole);
  if (!before || !selected || !after) return print(@[ @"none", place, role ]);
  print(@[ @"ok", place, [NSString stringWithFormat:@"%ld", (long)range.location], before, selected, after ]);
}

static void selectText(NSString *place, CFIndex location, CFIndex length) {
  __attribute__((objc_precise_lifetime)) id focused = focusedElement(&place); // kept alive for `element`
  AXUIElementRef element = (__bridge AXUIElementRef)focused;
  if (!focused) return print(@[ @"none" ]);
  CFRange wanted = CFRangeMake(location, length), now;
  AXValueRef value = AXValueCreate(kAXValueCFRangeType, &wanted);
  AXError error = AXUIElementSetAttributeValue(element, CFSTR("AXSelectedTextRange"), value);
  CFRelease(value);
  if (error != kAXErrorSuccess) return print(@[ @"none" ]);
  for (int i = 0; i < 15; i++) { // browsers need a moment
    if (readRange(element, &now) && now.location == location && now.length == length) {
      NSString *text = textInRange(element, now, textAttribute(element, CFSTR("AXValue")));
      return print(@[ @"ok", text ?: @"" ]);
    }
    usleep(20 * 1000);
  }
  print(@[ @"none" ]);
}

// The hotkey may still be held down, and would turn our ← into something else.
static void waitForKeysUp(void) {
  CGEventFlags held = kCGEventFlagMaskCommand | kCGEventFlagMaskAlternate | kCGEventFlagMaskControl | kCGEventFlagMaskShift;
  for (int i = 0; i < 100 && (CGEventSourceFlagsState(kCGEventSourceStateHIDSystemState) & held); i++) usleep(10 * 1000);
}

static void pressKeys(int count, const char *specs[]) {
  waitForKeysUp();
  CGEventSourceRef source = CGEventSourceCreate(kCGEventSourceStatePrivate);
  for (int i = 0; i < count; i++) {
    const char *spec = specs[i];
    CGEventFlags flags = kCGEventFlagMaskNumericPad | kCGEventFlagMaskSecondaryFn; // as real arrow keys have
    for (; *spec == 'o' || *spec == 's'; spec++) flags |= *spec == 'o' ? kCGEventFlagMaskAlternate : kCGEventFlagMaskShift;
    CGKeyCode key = *spec == 'L' ? 123 : 124;
    int times = *spec ? atoi(spec + 1) : 0;
    for (int n = 0; n < MIN(times, 100); n++) {
      for (int down = 1; down >= 0; down--) {
        CGEventRef event = CGEventCreateKeyboardEvent(source, key, down);
        CGEventSetFlags(event, flags);
        CGEventPost(kCGHIDEventTap, event);
        CFRelease(event);
      }
      usleep(3 * 1000);
    }
  }
  if (source) CFRelease(source);
  usleep(50 * 1000); // let the app catch up before anything reads what's selected
  print(@[ @"ok" ]);
}

// Types text the way an input method does: whole characters, whatever keyboard you have.
static void enterText(NSString *text) {
  waitForKeysUp();
  CGEventSourceRef source = CGEventSourceCreate(kCGEventSourceStatePrivate);
  for (NSUInteger from = 0; from < text.length;) {
    NSUInteger to = from; // one key press holds 20 units at most, and mustn't split an emoji
    while (to < text.length) {
      NSUInteger next = NSMaxRange([text rangeOfComposedCharacterSequenceAtIndex:to]);
      if (next - from > 20 && to > from) break;
      to = next;
    }
    NSMutableData *units = [NSMutableData dataWithLength:(to - from) * sizeof(unichar)];
    [text getCharacters:units.mutableBytes range:NSMakeRange(from, to - from)];
    for (int down = 1; down >= 0; down--) {
      CGEventRef event = CGEventCreateKeyboardEvent(source, 0, down);
      CGEventSetFlags(event, 0);
      CGEventKeyboardSetUnicodeString(event, to - from, units.bytes);
      CGEventPost(kCGHIDEventTap, event);
      CFRelease(event);
    }
    usleep(5 * 1000);
    from = to;
  }
  if (source) CFRelease(source);
  usleep(50 * 1000);
  print(@[ @"ok" ]);
}

int main(int argc, const char *argv[]) {
  @autoreleasepool {
    NSString *command = argc > 1 ? @(argv[1]) : @"";
    if (!AXIsProcessTrusted()) print(@[ @"denied" ]);
    else if ([command isEqualToString:@"read"] && argc == 3) readText(@(argv[2]));
    else if ([command isEqualToString:@"select"] && argc == 5) selectText(@(argv[2]), atol(argv[3]), atol(argv[4]));
    else if ([command isEqualToString:@"type"] && argc == 3) enterText(@(argv[2]));
    else if ([command isEqualToString:@"keys"]) pressKeys(argc - 2, argv + 2);
    else return 2;
  }
  return 0;
}
