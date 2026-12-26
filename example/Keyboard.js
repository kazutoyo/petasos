// Logs what the keyboard and two text fields report. test/keyboard.mjs compares it with the recording of a simulator.
import * as React from 'react';
import {useEffect, useRef} from 'react';
import {Keyboard, TextInput, View} from 'react-native';

const NAMES = ['WillShow', 'DidShow', 'WillHide', 'DidHide', 'WillChangeFrame', 'DidChangeFrame'];
const log = (name, detail) => console.log('KEYBOARD ' + JSON.stringify([name, detail]));

export default function KeyboardScreen() {
  const second = useRef(null);
  useEffect(() => {
    const subs = NAMES.map(n => Keyboard.addListener('keyboard' + n, e => log(n, {height: e.endCoordinates.height, screenY: e.endCoordinates.screenY})));
    return () => subs.forEach(s => s.remove());
  }, []);
  return (
    <View style={{paddingTop: 80}}>
      {['a', 'b'].map(id => (
        <TextInput key={id} testID={id} ref={id === 'b' ? second : null} style={{height: 48}}
          onFocus={() => log(id + ' focus')} onBlur={() => log(id + ' blur')} onEndEditing={() => log(id + ' endEditing')}
          onSubmitEditing={() => second.current?.focus()} submitBehavior={id === 'a' ? 'submit' : 'blurAndSubmit'} />
      ))}
    </View>
  );
}
