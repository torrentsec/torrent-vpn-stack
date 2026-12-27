'use strict';

const PROVIDER_HOSTS = Object.freeze([
  'account.proton.me', 'airvpn.org', 'www.privateinternetaccess.com', 'windscribe.com', 'mullvad.net', 'ivpn.net', 'www.ivpn.net',
]);
// The only websites this app will ever hand to the browser.
const ALLOWED_HOSTS = Object.freeze([...PROVIDER_HOSTS, 'docs.docker.com', 'www.docker.com']);

function isAllowedExternal(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return false;
  if (ALLOWED_HOSTS.includes(url.hostname)) return true;
  return url.hostname === 'github.com' && /^\/torrentsec(?:\/|$)/.test(url.pathname);
}

module.exports = { ALLOWED_HOSTS, isAllowedExternal };
