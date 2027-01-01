import * as React from 'react';
import {Pressable, ScrollView, StyleSheet, Text, TextInput, View} from 'react-native';

function Action({id, title, onPress, onTouchStart}) {
  return <Pressable accessibilityRole="button" testID={id} onPress={onPress} onTouchStart={onTouchStart}
    style={({pressed}) => [s.action, pressed && {opacity: 0.7}]}>
    <Text style={s.label}>{title}</Text>
  </Pressable>;
}

// #41: a parent render must preserve native edits to an uncontrolled field.
function Inputs() {
  const [count, setCount] = React.useState(0);
  const [code, setCode] = React.useState('');
  const [masked, setMasked] = React.useState(true);
  return <View>
    <Text style={s.note}>Draft · {count} edits</Text>
    <TextInput testID="draft" style={s.input} defaultValue="Start" onChangeText={() => setCount(n => n + 1)} />
    <Text style={s.note}>Uppercase code</Text>
    <TextInput testID="code" style={s.input} value={code} onChangeText={text => setCode(text.toUpperCase())} />
    <Text style={s.note}>Password</Text>
    <TextInput testID="password" style={s.input} secureTextEntry={masked} autoCapitalize="none" />
    <Action id="toggle" title={masked ? 'Show password' : 'Hide password'} onPress={() => setMasked(!masked)} />
  </View>;
}

// #40: moving the strip on touch-down must not steal the button's press.
function Presses() {
  const strip = React.useRef(null);
  const [presses, setPresses] = React.useState(0);
  const [page, setPage] = React.useState(1);
  return <View>
    <Text style={s.note}>Page {page} · Presses {presses}</Text>
    <Action id="next" title="Next page" onTouchStart={() => strip.current.scrollTo({x: page % 3 * 240, animated: true})}
      onPress={() => setPresses(n => n + 1)} />
    <ScrollView horizontal ref={strip} style={{width: 240}} scrollEventThrottle={16}
      onScroll={e => setPage(1 + Math.round(e.nativeEvent.contentOffset.x / 240))}>
      {['One', 'Two', 'Three'].map(title => <View key={title} style={s.page}><Text style={s.heading}>{title}</Text></View>)}
    </ScrollView>
  </View>;
}

// #19: the list can be stationary while its next page is still loading.
function Pages() {
  const [loaded, setLoaded] = React.useState(false);
  const [selected, setSelected] = React.useState(null);
  React.useEffect(() => {
    const timer = setTimeout(() => setLoaded(true), 4000);
    return () => clearTimeout(timer);
  }, []);
  return <View style={{flex: 1}}>
    <Text style={s.note}>{selected ? 'Selected ' + selected : loaded ? 'Page 2 ready' : 'Loading page 2'}</Text>
    <ScrollView testID="rows" style={{maxHeight: 300}}>
      {Array.from({length: loaded ? 24 : 6}, (_, i) =>
        <Action key={i} id={'row-' + i} title={'Item ' + i} onPress={() => setSelected('Item ' + i)} />)}
    </ScrollView>
  </View>;
}

const screens = {Inputs, Presses, Pages};

export default function App({extraScreens}) {
  const cases = {...screens, ...extraScreens};
  const [name, setName] = React.useState(null);
  const Screen = cases[name];
  return <View style={s.root}>
    <Text style={s.kicker}>PETASOS   /   REGRESSION</Text>
    <Text style={s.heading}>{name || 'Test cases'}</Text>
    {Screen ? <>
      <Action id="back" title="All cases" onPress={() => setName(null)} />
      <Screen />
    </> : Object.keys(cases).map(key =>
      <Action key={key} id={key} title={key} onPress={() => setName(key)} />)}
  </View>;
}

const s = StyleSheet.create({
  root: {flex: 1, paddingHorizontal: 22, paddingTop: 60, backgroundColor: '#f4f7fc'},
  kicker: {fontSize: 12, fontWeight: '700', letterSpacing: 1.5, color: '#36568c'},
  heading: {fontSize: 30, fontWeight: '700', color: '#152744', marginVertical: 14},
  action: {padding: 16, marginBottom: 10, borderRadius: 12, backgroundColor: '#204d99'},
  label: {fontSize: 16, fontWeight: '600', color: 'white'},
  note: {fontSize: 16, color: '#314464', marginVertical: 10},
  input: {height: 46, paddingHorizontal: 12, borderWidth: 1, borderColor: '#96aac9', borderRadius: 10, backgroundColor: 'white', color: '#152744'},
  page: {width: 240, height: 112, alignItems: 'center', justifyContent: 'center', backgroundColor: '#dce9ff'},
});
