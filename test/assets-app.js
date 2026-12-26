import * as React from 'react';
import {AppRegistry, Image, StatusBar, Text, View} from 'react-native';

globalThis.__petasos.loadFont('AppFont', 'file://fonts/app.ttf');
const text = {alignSelf: 'flex-start', fontSize: 20};
AppRegistry.registerComponent('main', () => () => (
  <View style={{paddingTop: 100}}>
    <StatusBar barStyle="light-content" />
    <Text testID="system" style={text}>mmmmmmmm</Text>
    <Text testID="app" style={[text, {fontFamily: 'AppFont'}]}>mmmmmmmm</Text>
    <Text testID="intl">{new Date(2025, 11, 11).toLocaleDateString('en-US', {month: 'short', day: 'numeric'}) + ' ' + (1234.5).toLocaleString()}</Text>
    <Image source={{uri: 'file://images/dot.png'}} style={{width: 100, height: 100}} />
    <Text testID="sizes">{['turned.jpg', 'flat.webp'].map(name => globalThis.__petasos.imageSize('file://images/' + name)).map(size => size && size.width + 'x' + size.height).join(' ')}</Text>
    <Image testID="turned" accessible source={{uri: 'file://images/turned.jpg'}} style={{width: 80, height: 160}} />
    <Image testID="flat" accessible source={{uri: 'file://images/flat.webp'}} style={{width: 160, height: 80}} />
  </View>
));
