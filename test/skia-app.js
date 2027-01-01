import React from 'react';
import {AppRegistry} from 'react-native';
import {Canvas, Group, Circle, BlurMask, Skia} from '@shopify/react-native-skia';
import {useSharedValue} from 'react-native-reanimated';
Skia.RuntimeEffect.Make('half4 main(float2 p) { return half4(1); }');
function App() {
  const x = useSharedValue(60);
  return <Canvas style={{width: 200, height: 200}}>
    <Group opacity={0.5}>
      <Circle cx={x} cy={60} r={30} color="#FF0000"><BlurMask blur={4} style="normal" /></Circle>
    </Group>
    <Circle cx={140} cy={140} r={20} color="blue" />
    <Circle cx={140} cy={60} r={25} color="green" style="stroke" strokeWidth={6} />
  </Canvas>;
}
AppRegistry.registerComponent('example', () => App);
