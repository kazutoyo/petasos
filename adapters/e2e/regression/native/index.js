import React from 'react';
import {registerRootComponent} from 'expo';
import {Pressable, Text, View} from 'react-native';
import {NavigationContainer} from '@react-navigation/native';
import {createNativeStackNavigator} from '@react-navigation/native-stack';
import {createBottomTabNavigator} from '@react-navigation/bottom-tabs';
import {Gesture, GestureDetector, GestureHandlerRootView} from 'react-native-gesture-handler';
import Animated, {runOnJS, useAnimatedStyle, useSharedValue, withTiming} from 'react-native-reanimated';
import App from '../App';

const Stack = createNativeStackNavigator();
const Tabs = createBottomTabNavigator();
function Action({id, title, onPress}) {
  return <Pressable testID={id} accessibilityRole="button" onPress={onPress}
    style={{padding: 18, margin: 10, backgroundColor: '#204d99', borderRadius: 12}}>
    <Text style={{color: 'white', fontSize: 16}}>{title}</Text>
  </Pressable>;
}
function Feed({navigation}) {
  return <Action id="details" title="Open article" onPress={() => navigation.navigate('Article', {number: 42})} />;
}
function Saved() {
  return <Text style={{padding: 20}}>Saved articles</Text>;
}
function Library() {
  return <Tabs.Navigator screenOptions={{headerShown: false, tabBarShowIcon: false}}>
    <Tabs.Screen name="Feed" component={Feed} options={{tabBarButtonTestID: 'feed'}} />
    <Tabs.Screen name="Saved" component={Saved} options={{tabBarButtonTestID: 'saved'}} />
  </Tabs.Navigator>;
}
function Article({navigation, route}) {
  return <View>
    <Text style={{padding: 20}}>Article {route.params.number}</Text>
    <Action id="share" title="Share article" onPress={() => navigation.navigate('Share')} />
    <Action id="return" title="Back to library" onPress={() => navigation.goBack()} />
  </View>;
}
function Share({navigation}) {
  return <Action id="dismiss" title="Close share sheet" onPress={() => navigation.goBack()} />;
}
function Navigation() {
  return <NavigationContainer>
    <Stack.Navigator screenOptions={{headerShown: false}}>
      <Stack.Screen name="Library" component={Library} />
      <Stack.Screen name="Article" component={Article} />
      <Stack.Screen name="Share" component={Share} options={{presentation: 'modal'}} />
    </Stack.Navigator>
  </NavigationContainer>;
}
function Motion() {
  const offset = useSharedValue(0);
  const [status, setStatus] = React.useState('Drag right');
  const style = useAnimatedStyle(() => ({transform: [{translateX: offset.value}]}));
  const pan = Gesture.Pan().onUpdate(e => {
    offset.value = Math.max(0, Math.min(160, e.translationX));
  }).onEnd(e => {
    const done = e.translationX > 40;
    offset.value = withTiming(done ? 160 : 0, {duration: 250}, finished => {
      if (finished) runOnJS(setStatus)(done ? 'Drag complete' : 'Try again');
    });
  });
  return <View>
    <Text style={{padding: 16}}>{status}</Text>
    <GestureDetector gesture={pan}>
      <View testID="track" style={{height: 90, backgroundColor: '#dce9ff'}}>
        <Animated.View style={[{width: 80, height: 90, backgroundColor: '#204d99'}, style]} />
      </View>
    </GestureDetector>
  </View>;
}
function Root() {
  return <GestureHandlerRootView style={{flex: 1}}><App extraScreens={{Navigation, Motion}} /></GestureHandlerRootView>;
}
registerRootComponent(Root);
