# Native stack headers

The screens shadow nodes normally get their frames from UIKit or Android views.
The headless host has neither, and selects the platform after compilation.
After React commits, the screens module sends the equivalent insets and bar
positions to Fabric with setNativeProps. Yoga lays out the content and custom
controls. The driver supplies the two controls without React fibers, the title
and back button, using negative IDs derived from their owners' tags.

No device measurements were taken. The portrait model uses the host's existing
62 pt and 24 dp top insets, a 54 pt iOS 27 bar and a 56 dp Android action bar.
The 16-unit side inset, Android navigation slot of one bar height, iOS back
width (36 plus 8 per character, capped at a third of the screen) and title
width (10 per character) are estimates. Large titles and scroll-dependent
bar minimization are outside this model.
