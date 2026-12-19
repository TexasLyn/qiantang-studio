// Explicit local launch mode. No credentials or model selection are inferred.
process.env.MAGPIE_URL ||= 'http://127.0.0.1:3425/v1'
await import('./server.js')
