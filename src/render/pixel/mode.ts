/** Pixel art is the default look. Add ?art=classic to the URL to get the old gray-box shapes back. */
export const PIXEL_ART = typeof location === 'undefined' || !/[?&]art=classic\b/.test(location.search);
