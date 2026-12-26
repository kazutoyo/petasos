import 'react-native/Libraries/Core/InitializeCore';
import {AppRegistry} from 'react-native';
import App from './App';
import KeyboardScreen from './Keyboard';
import Network from './Network';
import TextSizes from './TextSizes';

AppRegistry.registerComponent('main', () => App);
AppRegistry.registerComponent('keyboard', () => KeyboardScreen);
AppRegistry.registerComponent('network', () => Network);
AppRegistry.registerComponent('text', () => TextSizes);
