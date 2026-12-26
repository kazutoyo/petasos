import 'react-native/Libraries/Core/InitializeCore';
import React, {useState} from 'react';
import {AppRegistry, BackHandler, Platform, Pressable, SafeAreaView as OwnSafeAreaView, StyleSheet, View, Text, TextInput} from 'react-native';
import {Screen, ScreenStack, ScreenStackHeaderConfig, ScreenStackHeaderCenterView, ScreenStackHeaderLeftView, ScreenStackHeaderRightView} from 'react-native-screens';
import {SafeAreaProvider, SafeAreaView} from 'react-native-safe-area-context';

function App() {
  const [step, next] = useState(0);
  const [height, setHeight] = useState(-1);
  const [result, finish] = useState('');
  React.useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      finish('hardware');
      return true;
    });
    return () => sub.remove();
  }, []);
  const custom = <View testID="custom" style={{width: 80, height: 20}} />;
  return <ScreenStack style={{flex: 1}}>
    <Screen style={StyleSheet.absoluteFill} activityState={2}>
      <Text testID="home">{result}</Text>
      <ScreenStackHeaderConfig title="Home" />
    </Screen>
    {!result && <Screen style={StyleSheet.absoluteFill} activityState={2}
      preventNativeDismiss={step === 3} nativeBackButtonDismissalEnabled={false}
      onNativeDismissCancelled={() => next(4)}
      onDismissed={e => finish('dismissed ' + e.nativeEvent.dismissCount)}
      onHeaderBackButtonClicked={() => finish('clicked')}
      onHeaderHeightChange={e => setHeight(e.nativeEvent.headerHeight)}>
      <Pressable style={{flex: 1}} testID="body" onPress={() => next(step + 1)}>
        <Text testID="height">{height}</Text>
      </Pressable>
      <ScreenStackHeaderConfig title="Details" hidden={step === 1} translucent={step >= 2} backButtonInCustomView>
        {step === 0 && (Platform.OS === 'android'
          ? <ScreenStackHeaderLeftView style={{flex: 1}}><View style={{flex: 1}}>{custom}</View></ScreenStackHeaderLeftView>
          : <ScreenStackHeaderCenterView>{custom}</ScreenStackHeaderCenterView>)}
        {step === 2 && <ScreenStackHeaderCenterView>{custom}</ScreenStackHeaderCenterView>}
        <ScreenStackHeaderRightView><View testID="right" style={{width: 32, height: 24}} /></ScreenStackHeaderRightView>
      </ScreenStackHeaderConfig>
    </Screen>}
  </ScreenStack>;
}
AppRegistry.registerComponent('example', () => App);

function Sheet() {
  const [open, setOpen] = useState(true), [presses, setPresses] = useState(0);
  return <View style={{flex: 1}}>
    <ScreenStack style={{flex: 1}}>
      <Screen style={StyleSheet.absoluteFill} activityState={2}>
        <Text testID="home">{open ? 'behind' : 'dismissed'}</Text>
        <ScreenStackHeaderConfig hidden />
      </Screen>
      {open && <Screen style={StyleSheet.absoluteFill} activityState={2} stackPresentation="formSheet"
        sheetAllowedDetents={[0.5]} sheetGrabberVisible onDismissed={() => setOpen(false)}>
        <Pressable testID="sheet" style={{flex: 1}} onPress={() => setPresses(presses + 1)}><Text /></Pressable>
        <Text testID="pressed" style={{position: 'absolute'}}>{presses}</Text>
        <TextInput testID="field" style={{position: 'absolute', bottom: 40, left: 0, right: 0, height: 40}} />
      </Screen>}
    </ScreenStack>
    <View testID="beside" style={{position: 'absolute', bottom: 0, left: 0, right: 0, height: 60}} />
  </View>;
}
AppRegistry.registerComponent('sheet', () => Sheet);

// Four safe area views on top of each other, each with a child that fills it.
const fill = id => <View testID={id} style={{flex: 1}} />;
AppRegistry.registerComponent('safe', () => () => <SafeAreaProvider>
  <SafeAreaView style={[StyleSheet.absoluteFill, {padding: 10}]}>{fill('added')}</SafeAreaView>
  <SafeAreaView edges={{bottom: 'maximum'}} style={[StyleSheet.absoluteFill, {padding: 10, paddingBottom: 100}]}>{fill('maximum')}</SafeAreaView>
  <SafeAreaView mode="margin" edges={['top']} style={StyleSheet.absoluteFill}>{fill('margin')}</SafeAreaView>
  <OwnSafeAreaView style={StyleSheet.absoluteFill}>{fill('own')}</OwnSafeAreaView>
</SafeAreaProvider>);
