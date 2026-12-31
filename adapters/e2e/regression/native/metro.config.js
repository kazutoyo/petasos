const {getDefaultConfig} = require('expo/metro-config');
const path = require('node:path');

const config = getDefaultConfig(__dirname);
config.watchFolders.push(path.resolve(__dirname, '..'));
config.resolver.nodeModulesPaths = [path.join(__dirname, 'node_modules')];
module.exports = config;
