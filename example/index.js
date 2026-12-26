import 'react-native/Libraries/Core/InitializeCore';
import {AppRegistry} from 'react-native';
import App from './App';
import KeyboardScreen from './Keyboard';

AppRegistry.registerComponent('main', () => App);
AppRegistry.registerComponent('keyboard', () => KeyboardScreen);
