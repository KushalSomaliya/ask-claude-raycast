// Reads and selects text at the cursor in the app in front, which Raycast can't do: it only hands
// over text that's already selected. Fix Spelling builds this on your Mac the first time it runs
// (see src/mac.ts). It uses the Accessibility access Raycast already has, and talks to nothing
// but the app in front.
//
//   text-at-cursor read              the selection or cursor, and the text around it
//   text-at-cursor select 12 4       select 4 characters from position 12
//   text-at-cursor keys osL6 R1      press ⌥⇧← six times, then → once (o = ⌥, s = ⇧)
//
// Prints a status and then its answer, separated by NUL characters. Positions count UTF-16 units,
// the way both macOS and JavaScript do.
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>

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

// The text field (or whatever else has the keyboard) in the app in front.
static id focusedElement(void) {
  pid_t pid = NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier;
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

static void readText(void) {
  __attribute__((objc_precise_lifetime)) id focused = focusedElement(); // kept alive for `element`
  AXUIElementRef element = (__bridge AXUIElementRef)focused;
  if (!focused) return print(@[ @"none", @"" ]);
  NSString *role = textAttribute(element, CFSTR("AXRole")) ?: @"";
  if ([textAttribute(element, CFSTR("AXSubrole")) isEqualToString:@"AXSecureTextField"]) return print(@[ @"secure" ]);

  CFRange range;
  if (!readRange(element, &range)) return print(@[ @"none", role ]);
  NSString *whole = textAttribute(element, CFSTR("AXValue"));
  id count = attribute(element, CFSTR("AXNumberOfCharacters"));
  CFIndex total = [count isKindOfClass:[NSNumber class]] ? [count integerValue] : (CFIndex)whole.length;
  CFIndex end = range.location + range.length;
  if (end > total) return print(@[ @"none", role ]);

  CFIndex from = MAX(0, range.location - kAround);
  NSString *before = textInRange(element, CFRangeMake(from, range.location - from), whole);
  NSString *selected = textInRange(element, range, whole);
  NSString *after = textInRange(element, CFRangeMake(end, MIN(kAround, total - end)), whole);
  if (!before || !selected || !after) return print(@[ @"none", role ]);
  print(@[ @"ok", [NSString stringWithFormat:@"%ld", (long)range.location], before, selected, after ]);
}

static void selectText(CFIndex location, CFIndex length) {
  __attribute__((objc_precise_lifetime)) id focused = focusedElement(); // kept alive for `element`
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

int main(int argc, const char *argv[]) {
  @autoreleasepool {
    NSString *command = argc > 1 ? @(argv[1]) : @"";
    if (!AXIsProcessTrusted()) print(@[ @"denied" ]);
    else if ([command isEqualToString:@"read"]) readText();
    else if ([command isEqualToString:@"select"] && argc == 4) selectText(atol(argv[2]), atol(argv[3]));
    else if ([command isEqualToString:@"keys"]) pressKeys(argc - 2, argv + 2);
    else return 2;
  }
  return 0;
}
