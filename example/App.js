// App under test. Public react-native API only, no test hooks.
import * as React from 'react';
import {useEffect, useRef, useState} from 'react';
import {Animated, FlatList, Pressable, StyleSheet, Text, TextInput, View} from 'react-native';

const ITEMS = Array.from({length: 500}, (_, i) => ({id: String(i), title: `Item ${i}`}));

function Login({onDone}) {
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const ready = email.includes('@') && pw.length >= 4 && !busy;
  return (
    <View style={s.pad}>
      <Text style={s.h1}>Sign in</Text>
      <TextInput testID="email" style={s.input} placeholder="Email" value={email} onChangeText={setEmail} />
      <TextInput testID="password" style={s.input} placeholder="Password" secureTextEntry value={pw} onChangeText={setPw} />
      <Pressable testID="login" disabled={!ready} style={[s.btn, !ready && s.off]}
        onPress={() => { setBusy(true); setTimeout(onDone, 800); }}>
        <Text style={s.btnText}>{busy ? 'Signing in...' : 'Log in'}</Text>
      </Pressable>
    </View>
  );
}

function Detail({item, onAdd, onClose}) {
  const opacity = useRef(new Animated.Value(0)).current;
  const [shown, setShown] = useState(false);
  useEffect(() => {
    Animated.timing(opacity, {toValue: 1, duration: 300, useNativeDriver: true}).start(() => setShown(true));
  }, [opacity]);
  return (
    <Animated.View style={[StyleSheet.absoluteFill, s.sheet, {opacity}]}>
      <Text style={s.h1}>{item.title}</Text>
      <Text>{shown ? 'Ready' : 'Animating'}</Text>
      <Pressable testID="add" style={s.btn} onPress={onAdd}><Text style={s.btnText}>Add to cart</Text></Pressable>
      <Pressable testID="close" style={s.btn} onPress={onClose}><Text style={s.btnText}>Close</Text></Pressable>
    </Animated.View>
  );
}

function Home() {
  const [cart, setCart] = useState([]);
  const [open, setOpen] = useState(null);
  const [toast, setToast] = useState(true);
  useEffect(() => { const t = setTimeout(() => setToast(false), 3000); return () => clearTimeout(t); }, []);
  return (
    <View style={s.fill}>
      <Text testID="cart" style={s.h1}>{`Cart: ${cart.length}`}</Text>
      <FlatList testID="list" refreshing={false} onRefresh={() => {}} data={ITEMS} keyExtractor={i => i.id}
        renderItem={({item}) => (
          <Pressable testID={`row-${item.id}`} style={s.row} onPress={() => setOpen(item)}>
            <Text>{item.title}</Text>
          </Pressable>
        )} />
      {toast && <View testID="toast" style={s.toast}><Text>Welcome back</Text></View>}
      {open && <Detail item={open} onAdd={() => setCart(c => [...c, open.id])} onClose={() => setOpen(null)} />}
    </View>
  );
}

export default function App() {
  const [user, setUser] = useState(false);
  return <View style={s.root}>{user ? <Home /> : <Login onDone={() => setUser(true)} />}</View>;
}

const s = StyleSheet.create({
  root: {flex: 1, backgroundColor: 'white', paddingTop: 50}, fill: {flex: 1}, pad: {padding: 20},
  h1: {fontSize: 24, fontWeight: '700', margin: 12},
  input: {height: 48, borderWidth: 1, borderColor: '#999', borderRadius: 8, margin: 8, paddingHorizontal: 12},
  btn: {height: 48, backgroundColor: '#2563eb', borderRadius: 8, margin: 8, alignItems: 'center', justifyContent: 'center'},
  off: {opacity: 0.4}, btnText: {color: 'white'},
  row: {height: 60, justifyContent: 'center', paddingHorizontal: 20, borderBottomWidth: 1, borderColor: '#ddd'},
  toast: {position: 'absolute', left: 10, right: 10, top: 50, height: 64, backgroundColor: '#fde68a', padding: 20},
  sheet: {backgroundColor: 'white', padding: 20},
});
