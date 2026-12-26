// A flow for src/run.mjs that opens an app offline and prints what is on screen and which native modules it did not find.
// It goes on where a test would fail because the app used native code that petasos has no stand-in for.
export default [['launch', {explore: true}], ['advance', {ms: 3000}], ['observe'], ['report']];
