// Backend URL is derived from the browser address bar, so the same zimlet
// works for any Zimbra hostname, IP or port (Modern UI is served over HTTPS).
//
// Default: https://<current-host>:8099
//
// If the backend lives on another host, or is reverse-proxied under the
// Zimbra origin, adjust the constants below or set at runtime:
//   window.__ZIMBRA_AI_REPLY_CONFIG__ = { backendUrl: 'https://ai.example.com:8099' };

// Full backend URL. Leave empty for auto-detection.
export const BACKEND_URL_OVERRIDE = '';

// Port on the same host as the Zimbra web client.
// Leave empty to use the page origin (useful behind a reverse proxy).
export const BACKEND_PORT = 8099;

// Optional path prefix when the backend is reverse-proxied, e.g. '/ai-reply'.
export const BACKEND_PATH_PREFIX = '';

// Zimbra Modern UI executes zimlets inside a same-origin `about:blank` sandbox
// iframe, where window.location.hostname is empty. Prefer the top window's
// location, then ancestorOrigins/document.referrer as fallbacks.
function resolveLocation() {
	const candidates = [];
	const push = loc => {
		try {
			if (loc && loc.hostname) {
				candidates.push({
					protocol: loc.protocol,
					hostname: loc.hostname,
					port: loc.port,
					origin: loc.origin
				});
			}
		} catch (err) {
			// cross-origin access can throw; try the next source
		}
	};

	if (typeof window !== 'undefined') {
		push(window.location);
		try {
			push(window.parent && window.parent.location);
		} catch (err) {
			// ignore
		}
		try {
			push(window.top && window.top.location);
		} catch (err) {
			// ignore
		}
		if (!candidates.length) {
			try {
				const ancestors = window.location && window.location.ancestorOrigins;
				if (ancestors && ancestors.length) {
					const url = new URL(ancestors[0]);
					push(url);
				}
			} catch (err) {
				// ignore
			}
			try {
				if (typeof document !== 'undefined' && document.referrer) {
					push(new URL(document.referrer));
				}
			} catch (err) {
				// ignore
			}
		}
	}
	return candidates[0] || null;
}

function runtimeConfig() {
	try {
		if (typeof window !== 'undefined' && window.__ZIMBRA_AI_REPLY_CONFIG__) {
			return window.__ZIMBRA_AI_REPLY_CONFIG__;
		}
	} catch (err) {
		// ignore
	}
	try {
		if (typeof window !== 'undefined' && window.top && window.top.__ZIMBRA_AI_REPLY_CONFIG__) {
			return window.top.__ZIMBRA_AI_REPLY_CONFIG__;
		}
	} catch (err) {
		// ignore
	}
	return {};
}

// Read on every request, so window.__ZIMBRA_AI_REPLY_CONFIG__ can be set at any
// time (for example from another zimlet or the browser console).
export function getBackendUrl() {
	const runtime = runtimeConfig();
	if (runtime.backendUrl) {
		return String(runtime.backendUrl).replace(/\/+$/, '');
	}
	if (BACKEND_URL_OVERRIDE) {
		return String(BACKEND_URL_OVERRIDE).replace(/\/+$/, '');
	}

	const loc = resolveLocation();
	if (!loc) {
		return `https://localhost:${BACKEND_PORT || 8099}`;
	}

	const protocol = loc.protocol === 'http:' ? 'http' : 'https';
	const hostname = loc.hostname;
	const port = BACKEND_PORT ? `:${BACKEND_PORT}` : (loc.port ? `:${loc.port}` : '');
	const base = hostname ? `${protocol}://${hostname}${port}` : (loc.origin || `https://localhost:${BACKEND_PORT || 8099}`);
	const prefix = BACKEND_PATH_PREFIX
		? `/${String(BACKEND_PATH_PREFIX).replace(/^\/+|\/+$/g, '')}`
		: '';
	return `${base}${prefix}`;
}

// Optional shared token. It is baked into the JavaScript bundle and is visible
// to every user, so it is NOT a real secret: it only filters random requests.
// Leave empty (recommended) and protect the backend with a firewall, CORS and
// rate limiting, or put it behind an authenticating reverse proxy.
export const AI_TOKEN = '';

// Client-side timeout; keep slightly above AI_OLLAMA_TIMEOUT on the server.
export const REQUEST_TIMEOUT_MS = 200000;
