import 'react-native/Libraries/Core/InitializeCore';
import React, {useState} from 'react';
import {AppRegistry, BackHandler, Platform, Pressable, StyleSheet, View, Text} from 'react-native';
import {Screen, ScreenStack, ScreenStackHeaderConfig, ScreenStackHeaderCenterView, ScreenStackHeaderLeftView, ScreenStackHeaderRightView} from 'react-native-screens';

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
