// Run on the deployment host. Keep the metrics bearer on loopback, even on redirects.
const api = 'http://127.0.0.1:3000'
const ui = process.argv.includes('--browser-qa') ? 'http://127.0.0.1:5197' : 'http://127.0.0.1:8080'
const token = process.env.METRICS_ACCESS_TOKEN
const get = (url, headers) =>
  fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(5000) })

async function check(name, probe) {
  try {
    if (!(await probe())) throw new Error()
    console.log('PASS', name)
  } catch {
    console.error('FAIL', name)
    process.exitCode = 1
  }
}

await check('Frontend login route', async () => {
  const response = await get(ui + '/login')
  return response.ok && (await response.text()).includes('id="root"')
})
for (const path of ['live', 'ready', 'worker']) {
  await check('/health/' + path, async () => {
    const response = await get(api + '/health/' + path)
    if (!response.ok) return false
    const { status, checks } = await response.json()
    if (path === 'worker') return status === 'active'
    return status === 'ok' && (path === 'live' ||
      (checks?.database === 'up' && checks?.redis === 'up'))
  })
}
await check('Anonymous metrics rejected', async () => (await get(api + '/metrics')).status === 401)
await check('Authenticated metrics', async () => {
  if (!token) return false
  const response = await get(api + '/metrics', { Authorization: 'Bearer ' + token })
  return response.ok && (await response.text()).includes('# TYPE taskforge_http_requests_total counter')
})
