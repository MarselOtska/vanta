const { getDefaultConfig } = require("expo/metro-config");
const path = require("path");

const config = getDefaultConfig(__dirname);
// The inspection core is shared with its tests and lives outside the app folder.
config.watchFolders = [path.resolve(__dirname, "../../packages/edge")];
config.resolver.nodeModulesPaths = [path.resolve(__dirname, "node_modules")];
module.exports = config;
