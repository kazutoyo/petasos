// Optional offline smoke test for the Bluesky E2E bundle. Stop before contacting a server.
export default [
  ['launch', {}],
  ['assertVisible', {id: 'signInButton'}],
  ['tapOn', {id: 'e2eOpenLoggedOutView'}],
  ['tapOn', {id: 'signInButton'}],
  ['assertVisible', {id: 'loginForm'}],
  ['dismissKeyboard'],
  ['tapOn', {id: 'selectServiceButton'}],
  ['tapOn', {id: 'manualSelectBtn'}],
  ['assertVisible', {id: 'customServerTextInput'}],
];
