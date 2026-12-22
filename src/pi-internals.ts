// The parts of pi that dgpt needs and pi does not export. pi is pinned to an exact version, so a change in one of
// them shows up in the type check of a pi update.
export { setupCli } from "../node_modules/@earendil-works/pi-coding-agent/dist/cli/setup.js";
export { isBunBinary } from "../node_modules/@earendil-works/pi-coding-agent/dist/config.js";
export { isOfflineModeEnabled } from "../node_modules/@earendil-works/pi-coding-agent/dist/core/package-manager.js";
export { fetchWithRetry } from "../node_modules/@earendil-works/pi-coding-agent/dist/utils/management-http.js";
export {
	formatVersionCheckError,
	isNewerPackageVersion,
} from "../node_modules/@earendil-works/pi-coding-agent/dist/utils/version-check.js";
