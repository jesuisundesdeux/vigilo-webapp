/**
 * Adds a Content-Security-Policy <meta> to the pages of the production build: only the scripts of
 * the build run, i.e. the files of the site and the inline scripts of the templates (by hash).
 * Pictures, API calls and frames may go to any instance, map or Panoramax server, whose addresses
 * are only known at run time.
 */
const crypto = require('crypto');
const HtmlWebpackPlugin = require('html-webpack-plugin');

function policy(html) {
	const hashes = [];
	const re = /<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g;
	let match;
	while ((match = re.exec(html)) !== null) {
		hashes.push("'sha256-" + crypto.createHash('sha256').update(match[1], 'utf8').digest('base64') + "'");
	}
	return [
		"default-src 'self'",
		["script-src 'self'"].concat(hashes).join(' '),
		"style-src 'self' 'unsafe-inline'",
		"img-src 'self' https: http: data: blob:",
		"font-src 'self' data:",
		"connect-src 'self' https: http: data: blob:",
		"frame-src https: http:",
		"object-src 'none'",
		"base-uri 'self'",
		"form-action 'self'"
	].join('; ');
}

module.exports = class CspPlugin {
	apply(compiler) {
		compiler.hooks.compilation.tap('CspPlugin', (compilation) => {
			// last stage: the page is complete (inline scripts, manifest, assets)
			HtmlWebpackPlugin.getHooks(compilation).beforeEmit.tap({ name: 'CspPlugin', stage: 1000 }, (data) => {
				if (!/<head>/.test(data.html)) {
					throw new Error('CspPlugin: no <head> in ' + data.outputName);
				}
				data.html = data.html.replace('<head>', () =>
					'<head><meta http-equiv="Content-Security-Policy" content="' + policy(data.html) + '">');
				return data;
			});
		});
	}
};
