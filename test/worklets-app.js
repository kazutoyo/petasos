import 'react-native/Libraries/Core/InitializeCore';
import React, {useEffect, useState} from 'react';
import {AppRegistry, Pressable, Text, View} from 'react-native';
import Animated, {Easing, FadeIn, FadeOut, LinearTransition, runOnJS, withSpring, useAnimatedReaction, useAnimatedScrollHandler, useAnimatedStyle, useSharedValue, withTiming} from 'react-native-reanimated';
import {createWorkletRuntime, runOnRuntimeSync, scheduleOnRN, scheduleOnUI} from 'react-native-worklets';

const worker = createWorkletRuntime({name: 'test'});
const answer = runOnRuntimeSync(worker, () => {
  'worklet';
  return 42;
});

function App() {
  const x = useSharedValue(0);
  const [done, finish] = useState(false);
  const [tap, press] = useState(false);
  const [exit, exited] = useState(false);
  const [scroll, scrolled] = useState(false);
  const [reaction, reacted] = useState(false);
  const spring = useSharedValue(0);
  const [settled, settle] = useState(false);
  const [entered, enter] = useState(false);
  const [layout, resized] = useState(false);
  const [clock, setClock] = useState(0);
  useEffect(() => {
    scheduleOnUI(() => {
      'worklet';
      requestAnimationFrame(start => {
        const date = Date.now();
        requestAnimationFrame(end => {
          if (end === performance.now() && Date.now() - date === end - start) {
            scheduleOnRN(setClock, end - start);
          }
        });
      });
    });
    spring.value = withSpring(1, {duration: 180}, ok => {
      if (ok) runOnJS(settle)(true);
    });
    x.value = withTiming(160, {duration: 320, easing: Easing.linear}, ok => {
      if (ok) scheduleOnRN(finish, true);
    });
  }, []);
  useAnimatedReaction(() => x.value >= 80, reached => {
    if (reached) scheduleOnRN(reacted, true);
  });
  const move = useAnimatedStyle(() => ({transform: [{translateX: x.value}]}));
  const fade = useAnimatedStyle(() => ({opacity: 1 - x.value / 160}));
  const onScroll = useAnimatedScrollHandler(event => {
    if (event.contentOffset.y > 0) scheduleOnRN(scrolled, true);
  });
  return <View style={{flex: 1}}>
    <Animated.View testID="move" style={[{width: 48, height: 48}, move]}>
      <Pressable style={{flex: 1}} onPress={() => press(true)} />
    </Animated.View>
    <Animated.View testID="fade" style={[{width: 40, height: 40}, fade]} />
    <Text testID="result" style={{height: 24}}>{[reaction && 'half', done && 'done', tap && 'tap', exit && 'exit', scroll && 'scroll'].filter(Boolean).join(' ')}</Text>
    <Animated.View testID="size" style={{width: tap ? 80 : 40, height: 40}}
      entering={FadeIn.duration(96).withCallback(ok => {
        if (ok) scheduleOnRN(enter, true);
      })}
      layout={LinearTransition.duration(96).withCallback(ok => {
        if (ok) scheduleOnRN(resized, true);
      })} />
    <Text testID="more">{[answer, clock, settled && 'spring', entered && 'enter', layout && 'layout'].filter(Boolean).join(' ')}</Text>
    {!tap && <Animated.View testID="exit" style={{width: 50, height: 50, backgroundColor: 'red'}}
      exiting={FadeOut.duration(160).withCallback(ok => {
        if (ok) scheduleOnRN(exited, true);
      })} />}
    <Animated.ScrollView onScroll={onScroll} scrollEventThrottle={16}>
      <View style={{height: 2000}} />
    </Animated.ScrollView>
  </View>;
}
AppRegistry.registerComponent('example', () => App);
