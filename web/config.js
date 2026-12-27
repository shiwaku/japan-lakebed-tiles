import {BASE} from './lake.js';

const params = new URLSearchParams(location.search);
export const local = params.has('local');
export const generated = params.has('generated');
export const archiveUrl = generated
  ? new URL('./japan-lakebed-tiles.pmtiles', location.href).href
  : local
    ? new URL('./local/lakebed.pmtiles', location.href).href
    : 'https://catalog.shi-works.com/jp-gsi/lakebed/jp-gsi-lakebed.pmtiles';
export const baseUrl = local ? new URL('./local/terrain', location.href).href : BASE;
