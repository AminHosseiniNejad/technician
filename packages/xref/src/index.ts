/**
 * Cross-reference, call tree, search and version diff over one ProgramModel.
 * Built only from Network.accesses, so it works the same for Classic and TIA.
 */
export { buildIndex, type XrefIndex } from './xrefIndex.js';
export { callTree } from './callTree.js';
export { search } from './search.js';
export { diffVersions, diffBlock, networkText, interfaceText } from './diff.js';
export { versionStats } from './stats.js';
