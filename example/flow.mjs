// Steps run in order. `launch` takes [width dp, height dp, pixel ratio].
export default [
  ['launch', [411.43, 923.43, 2.625]], ['assertVisible', {text: 'Sign in'}],
  ['tapOn', {id: 'login'}], ['assertVisible', {text: 'Log in'}],              // disabled button must do nothing
  ['tapOn', {id: 'email'}], ['inputText', 'me@example.com'],
  ['tapOn', {id: 'password'}], ['inputText', 'hunter2'],
  ['tapOn', {id: 'login'}], ['assertVisible', {text: 'Signing in...'}],
  ['assertVisible', {text: 'Cart: 0'}],                                        // 800 ms timer
  ['tapOn', {id: 'row-0'}], ['assertNotVisible', {id: 'add'}],                 // covered by the toast
  ['assertNotVisible', {id: 'toast'}],                                         // 3 s timer
  ['tapOn', {id: 'row-0'}], ['assertVisible', {text: 'Ready'}],                // native-driven animation end
  ['tapOn', {id: 'add'}], ['tapOn', {id: 'close'}], ['assertVisible', {text: 'Cart: 1'}],
  ['scrollUntilVisible', {list: 'list', id: 'row-300'}],
  ['tapOn', {id: 'row-300'}], ['assertVisible', {text: 'Item 300'}],
  ['tapOn', {id: 'add'}], ['tapOn', {id: 'close'}], ['assertVisible', {text: 'Cart: 2'}],
];
