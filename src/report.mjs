// A flow for src/run.mjs that opens an app offline and prints what is on screen and which native modules it did not find.
export default [['launch', {}], ['advance', {ms: 3000}], ['observe'], ['report']];
