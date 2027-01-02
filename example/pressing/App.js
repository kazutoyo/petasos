import React, {useRef, useState} from 'react';
import {Animated, Pressable, ScrollView, Text, View, useWindowDimensions} from 'react-native';
const ink = '#181815',
  paper = '#faf8f1',
  orange = '#ff5427';
const albums = [
  'Half Light',
  'Oceans',
  'Quiet Hours',
  'Sideways',
  'In Transit',
  'Field Notes',
  'Stereo Sun',
  'Violet',
  'Between Lines',
  'Late Shift',
  'Soft Focus',
  'Tidal',
  'Sun Room',
  'Low End',
  'After Rain',
  'Mono',
];
const artists = [
  'Nori Lane',
  'Alba Vale',
  'Otis May',
  'Kite Club',
  'Yuki West',
  'Luca Reed',
  'Milo Cove',
  'Ada Ray',
];
const colors = [
  ['#fa5024', '#251e1b'],
  ['#1753c9', '#bbf8fa'],
  ['#d2cdf9', '#4e358c'],
  ['#ffcb28', '#2e311c'],
  ['#135a43', '#e8ef72'],
  ['#ef899f', '#a22130'],
  ['#ff5724', '#ffdf74'],
  ['#49417e', '#f0d7ee'],
];

// Each sleeve is drawn entirely from React Native views.
function Sleeve({index, size}) {
  const focus = albums[index] === 'Soft Focus';
  const [bg, fg] = focus ? ['#fa5726', '#33190f'] : colors[index % colors.length];
  const pattern = (index + Math.floor(index / colors.length)) % 4;
  function layer(j) {
    if (focus)
      return {
        position: 'absolute',
        backgroundColor: j % 2 ? bg : fg,
        left: size * (0.03 + j * 0.026),
        top: size * (0.16 + j * 0.038),
        width: size * (0.94 - j * 0.052),
        height: size * (0.94 - j * 0.052),
        borderRadius: size,
      };
    if (pattern === 0)
      return {
        position: 'absolute',
        width: size * (1 - j * 0.09),
        height: size * (1 - j * 0.09),
        left: size * (0.16 + j * 0.045),
        top: size * (0.17 + j * 0.045),
        borderRadius: size,
        borderWidth: size * 0.025,
        borderColor: fg,
      };
    if (pattern === 1)
      return {
        position: 'absolute',
        width: size * 0.7,
        height: size * 0.33,
        left: size * (j * 0.08 - 0.16),
        top: size * (0.18 + j * 0.078),
        borderRadius: size,
        backgroundColor: j % 2 ? bg : fg,
      };
    if (pattern === 2)
      return {
        position: 'absolute',
        width: size * 0.064,
        height: size * (0.3 + 0.5 * Math.abs(Math.cos(j * 0.54))),
        left: size * (0.045 + j * 0.108),
        bottom: 0,
        backgroundColor: fg,
        borderRadius: size * 0.04,
      };
    return {
      position: 'absolute',
      width: size * 0.56,
      height: size * 0.56,
      left: size * (0.05 + (j % 3) * 0.22),
      top: size * (0.19 + Math.floor(j / 3) * 0.22),
      borderRadius: size * 0.28,
      borderWidth: size * 0.025,
      borderColor: fg,
    };
  }
  const shapes = Array.from({length: focus ? 14 : 9}, (_, j) => <View key={j} style={layer(j)} />);
  return (
    <View style={{height: size, width: size, overflow: 'hidden', backgroundColor: bg}}>
      {shapes}
      <Text
        style={{
          fontSize: size * 0.088,
          fontWeight: '900',
          color: fg,
          margin: size * 0.05,
          letterSpacing: -size * 0.004,
        }}
      >
        {albums[index].toUpperCase()}
      </Text>
    </View>
  );
}
const row = {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'};

function Detail({index, size, onAdd, onClose}) {
  const slide = useRef(new Animated.Value(900)).current;
  const fill = useRef(new Animated.Value(0)).current;
  const [added, setAdded] = useState(false);
  React.useEffect(() => {
    const animation = Animated.timing(slide, {toValue: 0, duration: 480, useNativeDriver: false});
    animation.start();
    return () => animation.stop();
  }, [slide]);
  function add() {
    onAdd();
    setAdded(true);
    Animated.timing(fill, {toValue: 1, duration: 340, useNativeDriver: false}).start();
  }
  return (
    <Animated.View
      style={{
        position: 'absolute',
        top: slide,
        left: 0,
        right: 0,
        bottom: 0,
        backgroundColor: paper,
      }}
    >
      <ScrollView contentContainerStyle={{padding: 21}}>
        <View style={[row, {marginBottom: 20}]}>
          <Text>12" / LP · 33 RPM</Text>
          <Pressable accessibilityRole="button" onPress={onClose} hitSlop={10}>
            <Text>Close</Text>
          </Pressable>
        </View>
        <Sleeve index={index} size={size} />
        <Text style={{fontSize: 40, fontWeight: '700', letterSpacing: -1.7, marginTop: 23}}>
          {albums[index]}
        </Text>
        <Text style={{fontSize: 22}}>{artists[index % artists.length]}</Text>
        <Text style={{fontSize: 16, marginTop: 21}}>Limited edition / 180g vinyl</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={added ? 'Added' : 'Add to bag'}
          disabled={added}
          onPress={add}
          style={{
            backgroundColor: ink,
            minHeight: 62,
            paddingVertical: 12,
            justifyContent: 'center',
            alignItems: 'center',
            marginTop: 32,
            borderRadius: 32,
            overflow: 'hidden',
          }}
        >
          <Animated.View
            style={{
              position: 'absolute',
              left: 0,
              top: 0,
              bottom: 0,
              width: fill.interpolate({inputRange: [0, 1], outputRange: ['0%', '100%']}),
              backgroundColor: orange,
            }}
          />
          <Text style={{color: 'white', textAlign: 'center', fontSize: 19, fontWeight: '700'}}>
            {added ? 'Added to bag' : 'Add to bag    /    $' + (24 + index)}
          </Text>
        </Pressable>
      </ScrollView>
    </Animated.View>
  );
}

export default function App() {
  const [open, setOpen] = useState(null);
  const [quantity, setQuantity] = useState(0);
  const {width, height} = useWindowDimensions();
  const tile = (width - 58) / 2;
  return (
    <View style={{flex: 1, backgroundColor: paper, paddingTop: 52}}>
      <View style={[row, {marginHorizontal: 21, height: 64}]}>
        <View style={row}>
          <View
            style={{
              width: 25,
              height: 25,
              borderRadius: 14,
              backgroundColor: ink,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <View style={{backgroundColor: orange, width: 9, height: 9, borderRadius: 5}} />
          </View>
          <Text style={{fontSize: 29, fontWeight: '800', letterSpacing: -1.6}}> Pressing</Text>
        </View>
        <Text style={{fontSize: 17, fontWeight: '600'}}>Bag ({quantity})</Text>
      </View>
      <View style={{height: 1, backgroundColor: ink, marginHorizontal: 21}} />
      <View style={{flex: 1, overflow: 'hidden'}}>
        <ScrollView showsVerticalScrollIndicator={false} style={{display: open === null ? 'flex' : 'none'}}>
          <View style={{padding: 21}}>
            <Text style={{fontSize: 39, fontWeight: '700', letterSpacing: -1.7}}>New arrivals</Text>
            <Text style={{fontSize: 12, fontWeight: '700', marginTop: 9, letterSpacing: 1}}>
              VINYL / THIS WEEK
            </Text>
          </View>
          <View style={{flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 13}}>
            {albums.map((title, index) => (
              <Pressable
                key={title}
                accessibilityRole="button"
                accessibilityLabel={title}
                onPress={() => setOpen(index)}
                style={{paddingHorizontal: 8, height: tile + 77}}
              >
                <Sleeve index={index} size={tile} />
                <Text style={{fontSize: 18, fontWeight: '700', marginTop: 9}}>{title}</Text>
                <Text style={{fontSize: 14, marginTop: 3, color: '#595852'}}>
                  {artists[index % artists.length]} · ${24 + index}
                </Text>
              </Pressable>
            ))}
          </View>
        </ScrollView>
        {open !== null && (
          <Detail
            index={open}
            size={Math.max(0, Math.min(width - 42, height - 465))}
            onAdd={() => setQuantity((q) => q + 1)}
            onClose={() => setOpen(null)}
          />
        )}
      </View>
    </View>
  );
}
