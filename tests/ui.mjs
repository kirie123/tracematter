import { chromium } from 'playwright-core'
import { once } from 'node:events'
import { openStore } from '../factory/core.mjs'
import { serve } from '../factory/serve.mjs'
import assert from 'node:assert/strict'
import { readFileSync, mkdirSync } from 'node:fs'
const store = openStore(':memory:')
const server = serve(store, 0, 'UI test')
await once(server, 'listening')
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', (err) => errors.push(err.message))
  await page.goto('http://127.0.0.1:' + server.address().port)
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  await click('导入')
  await page.locator('input[type=file]').setInputFiles('examples/decisions.jsonl')
  await page.getByText(/新增 12/).waitFor()
  await click('关闭')
  const first = JSON.parse(readFileSync('examples/decisions.jsonl', 'utf8').split('\n')[0])
  await page.getByLabel('错误类型').fill('容量与授权')
  await page.getByLabel('可见依据').fill(first.history.at(-1).content)
  await page.getByLabel('专家指导').fill('先核对需求总和与现有容量，再决定是否需要澄清。')
  await page.getByLabel('修正动作').fill('{"action":"clarify","gap":4}')
  await click('保存修正')
  await click('运行验收')
  await page.locator('.tags .review').waitFor()
  await page.getByLabel('审核意见').fill('需求 10 小时，可用 6，小于需求。')
  await page.getByRole('checkbox').last().check()
  await click('核准样本')
  await page.locator('.tags .approved').waitFor()
  await click('训练预览')
  assert(!(await page.locator('.paper').innerText()).includes('先核对需求总和'))
  await click('数据集')
  await page.locator('.record').click()
  await click('操作记录')
  await page.locator('.record').first().click()
  await click('导出数据集')
  const download = page.waitForEvent('download')
  await page.getByText('下载 JSONL').click()
  const payload = JSON.parse(readFileSync(await (await download).path(), 'utf8'))
  assert.equal(payload.completion[0].content, '{"action":"clarify","gap":4}')
  await click('关闭')
  await page.reload()
  await page.locator('.tags .approved').waitFor()
  await page.setViewportSize({ width: 390, height: 844 })
  assert(await page.evaluate(() => document.body.scrollWidth <= 390))
  assert.deepEqual(errors, [])
  if (process.env.TM_SCREEN) {
    const demo = openStore('.tracematter/main.db')
    const s = serve(demo, 0, 'preview')
    await once(s, 'listening')
    try {
      await page.goto('http://127.0.0.1:' + s.address().port)
      await page.locator('.ticket').filter({ hasText: '移动端改版' }).click()
      await page.locator('.tags .review').waitFor()
      mkdirSync('.tracematter', { recursive: true })
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 940 })
        await page.screenshot({ path: '.tracematter/' + width + '.png', fullPage: true })
      }
    } finally {
      s.close()
      demo.close()
    }
  }
  console.log('PASS · import → edit → verify → approve → preview → export → reload → mobile')
} finally {
  await browser.close()
  server.close()
  store.close()
}
