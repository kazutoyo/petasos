// Public react-native API canary covering responder coords (#8), native-driven
// Animated (#10), Image.getSize/prefetch (#12), AppState/Platform.constants, and
// boundary scroll behavior (#19).
import * as React from 'react';
import {useEffect, useRef, useState} from 'react';
import {Animated, AppState, Image, Platform, ScrollView, StyleSheet, Text, View} from 'react-native';

const IMAGE_URI = 'https://example.test/canary.png';

function runtimeOk() {
  const c = Platform.constants;
  const v = c?.reactNativeVersion;
  if (!c || typeof v?.major !== 'number' || typeof v?.minor !== 'number' || typeof v?.patch !== 'number') return false;
  return Platform.OS === 'ios'
    ? c.interfaceIdiom === 'phone' || c.interfaceIdiom === 'pad'
    : typeof c.Model === 'string' && c.Model.length > 0;
}

export default function Canary() {
  const opacity = useRef(new Animated.Value(0)).current;
  const [anim, setAnim] = useState('running');
  const [image, setImage] = useState('loading');
  const [touch, setTouch] = useState('idle');

  useEffect(() => {
    Animated.timing(opacity, {toValue: 1, duration: 200, useNativeDriver: true}).start(({finished}) => {
      if (finished) setAnim('done');
    });

    let alive = true;
    Image.getSize(
      IMAGE_URI,
      (w, h) => {
        Image.prefetch(IMAGE_URI)
          .then(ok => { if (alive) setImage(`${w}x${h} (${ok ? 'prefetched' : 'failed'})`); })
          .catch(() => { if (alive) setImage('prefetch-error'); });
      },
      () => { if (alive) setImage('size-error'); },
    );
    return () => { alive = false; };
  }, [opacity]);

  return (
    <View style={s.root}>
      <Text testID="runtime">{`Runtime: ${AppState.currentState} / ${runtimeOk() ? 'ok' : 'bad'}`}</Text>
      <Animated.View style={{opacity}}>
        <Text testID="anim">{`Anim: ${anim}`}</Text>
      </Animated.View>
      <Text testID="image">{`Image: ${image}`}</Text>
      <View
        testID="touch-pad"
        style={s.pad}
        onStartShouldSetResponder={() => true}
        onResponderRelease={e => {
          const {pageX, pageY, locationX, locationY} = e.nativeEvent;
          const valid = [pageX, pageY, locationX, locationY].every(Number.isFinite)
            && locationX > 0 && locationY > 0 && locationY < 64
            && pageX > locationX && pageY > locationY;
          setTouch(valid ? 'ok' : 'bad');
        }}>
        <Text testID="touch">{`Touch: ${touch}`}</Text>
      </View>
      <ScrollView testID="short-list" style={s.list}>
        <Text style={s.row}>Edge 1</Text>
        <Text style={s.row}>Edge 2</Text>
      </ScrollView>
    </View>
  );
}

const s = StyleSheet.create({
  root: {flex: 1, backgroundColor: 'white', padding: 24, paddingTop: 50, gap: 12},
  pad: {height: 64, backgroundColor: '#e0f2fe', justifyContent: 'center', alignItems: 'center', borderRadius: 8},
  list: {height: 120, borderWidth: 1, borderColor: '#cbd5e1'},
  row: {padding: 12},
});
