# Keyboard and focus events on iOS

Recorded on 2026-12-26 with an iPhone 17 simulator (iOS 27.2, 402 x 874 points, Expo Go 58) from two `TextInput`s and listeners for all six keyboard events. `src/driver.js` sends the same events, and `test/keyboard.mjs` checks the order.

| Action | Events in order |
|---|---|
| Tap a field, keyboard hidden | `focus`, WillChangeFrame, WillShow, and about 390 ms later DidChangeFrame, DidShow |
| Tap another field | WillChangeFrame, WillShow, DidChangeFrame, DidShow (duration 0), then `endEditing` and `blur` of the old field, `focus` of the new one |
| Dismiss, or remove the focused field | WillChangeFrame, WillHide, `endEditing`, `blur`, and about 395 ms later DidChangeFrame, DidHide |

- The keyboard is 328 points high and starts at y = 546. When hidden it is at y = 874 with the same height.
- Showing and hiding report duration 383.3 and easing `keyboard`. `startCoordinates` is all zeros when showing.
- The very first keyboard after a cold start can differ: the keyboard events came before `focus`, and the height sometimes went through 301 first. The driver does not copy this.

On Android, React Native's source sends `blur` before `endEditing`. Its keyboard events are not recorded and the driver does not send them.
