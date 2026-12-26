import 'react-native/Libraries/Core/InitializeCore';
import React, {useState} from 'react';
import {AppRegistry, Pressable, Text, View} from 'react-native';
import {Gesture, GestureDetector, GestureHandlerRootView, RectButton, ScrollView, useTapGesture} from 'react-native-gesture-handler';
import Animated, {runOnJS, useAnimatedStyle, useSharedValue} from 'react-native-reanimated';

const row = {height: 80};
function App() {
  const [log, set] = useState('');
  const add = letter => set(s => s + letter);
  const tap = letter => Gesture.Tap().runOnJS(true).onEnd(() => add(letter));
  const x = useSharedValue(0);
  const style = useAnimatedStyle(() => ({transform: [{translateX: x.value}]}));
  const enabled = useSharedValue(true);
  const pan = Gesture.Pan().onUpdate(e => { 'worklet'; x.value = e.translationX; });
  const manual = Gesture.Manual()
    .onTouchesDown((e, manager) => { 'worklet'; manager.begin(); manager.activate(); })
    .onTouchesUp((e, manager) => { 'worklet'; manager.end(); })
    .onEnd(() => { 'worklet'; runOnJS(add)('M'); });
  const jsManual = Gesture.Manual().runOnJS(true)
    .onTouchesDown((e, manager) => manager.activate())
    .onTouchesUp((e, manager) => manager.end())
    .onEnd(() => add('J'));
  const hook = useTapGesture({enabled, onActivate: e => { 'worklet'; enabled.value = false; runOnJS(add)(e.x > 0 ? 'V' : '?'); }});
  const race = Gesture.Race(
    Gesture.Simultaneous(tap('T'), tap('+')),
    Gesture.LongPress().runOnJS(true).onStart(() => add('!'))
  );
  const horizontal = Gesture.Pan().activeOffsetX([-8, 8]).failOffsetY([-8, 8]).runOnJS(true)
    .onStart(() => add('H'));
  return <GestureHandlerRootView style={{flex: 1}}>
    <GestureDetector gesture={race}><Pressable style={row} onPress={() => add('!')}/></GestureDetector>
    <GestureDetector gesture={Gesture.Exclusive(tap('D').numberOfTaps(2), tap('S'))}><View style={row}/></GestureDetector>
    <GestureDetector gesture={Gesture.LongPress().runOnJS(true).onStart(() => add('L'))}><View testID="long" style={row}/></GestureDetector>
    <GestureDetector gesture={pan}><Animated.View testID="pan" style={[row, style]}/></GestureDetector>
    <GestureDetector gesture={Gesture.Fling().runOnJS(true).onStart(() => add('F'))}><View style={row}/></GestureDetector>
    <GestureDetector gesture={Gesture.Simultaneous(manual, jsManual)}><View style={row}/></GestureDetector>
    <RectButton style={row} onPress={() => add('B')}/>
    <GestureDetector gesture={hook}><View style={row}/></GestureDetector>
    <Text testID="log">{log}</Text>
    <ScrollView onScroll={() => set(s => s.includes('scrolled') ? s : s + 'scrolled')}>
      <GestureDetector gesture={horizontal}>
        <View style={{height: 1200}}/>
      </GestureDetector>
    </ScrollView>
  </GestureHandlerRootView>;
}
AppRegistry.registerComponent('example', () => App);
