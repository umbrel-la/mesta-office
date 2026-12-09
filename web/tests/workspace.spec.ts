import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'

const bookingApi = '/api/booking'
const demoTime = { start: '10:00', end: '11:00' }

async function myBookings(page: Page) {
  const response = await page.request.get(`${bookingApi}/bookings`)
  expect(response.ok()).toBeTruthy()
  return response.json()
}

async function openPlan(page: Page) {
  await page.goto('/')
  await expect(page.getByRole('heading', { level: 1, name: 'Бронирование рабочего места', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Места — на план офиса' })).toHaveText('места')
  await expect(page.getByText('ПРОСТРАНСТВО ДЛЯ РАБОТЫ')).toHaveCount(0)
  await expect(page.getByText(/Свободно \d+ из 11/)).toBeVisible()
}

test.afterEach(async ({ page }) => {
  if (page.url() === 'about:blank') return
  const response = await page.request.get(`${bookingApi}/bookings`)
  if (!response.ok()) return
  const rows: { id: string; status: string }[] = await response.json()
  await Promise.all(rows.filter(row => row.status === 'active')
    .map(row => page.request.delete(`${bookingApi}/bookings/${row.id}`)))
})

test('план, фильтры, масштаб, резервирование и отмена после обновления', async ({ page, browser, baseURL }) => {
  await openPlan(page)
  await expect(page.getByRole('list', { name: 'Легенда плана' })).toContainText('Моя бронь')
  await expect(page.getByRole('button', { name: 'Стол A-02, Занято' })).toBeVisible()
  await page.getByRole('button', { name: '2 этаж' }).click()
  await expect(page.getByRole('button', { name: 'Стол B-02, Свободно' })).toBeVisible()
  await page.getByRole('button', { name: 'Увеличить' }).click()
  await expect(page.locator('.floor-svg')).toHaveCSS('width', /px/)
  await expect(page.getByRole('button', { name: 'Сбросить масштаб' })).toBeEnabled()
  await page.getByRole('button', { name: 'Сбросить масштаб' }).click()
  await page.getByLabel('Дата', { exact: true }).fill('2098-12-09')
  await page.getByLabel('Конец', { exact: true }).fill('09:30')
  await expect(page.getByText(/окончание должно быть позже начала/)).toBeVisible()
  await page.getByLabel('Конец', { exact: true }).fill('11:00')
  await page.getByRole('button', { name: 'Стол B-02, Свободно' }).click()
  const card = page.getByRole('region', { name: 'Выбранное место' })
  await expect(card).toContainText('10:00–11:00 МСК')
  await expect(card).toContainText('2 этаж')
  await expect(card).toContainText('9 декабря')
  const recordedKeys: string[] = []
  await page.route('**/api/booking/bookings', async route => {
    if (route.request().method() !== 'POST') return route.continue()
    recordedKeys.push(route.request().headers()['idempotency-key'])
    if (recordedKeys.length === 1) {
      const response = await route.fetch()
      expect(response.status()).toBe(201)
      await route.abort('failed') // Simulate a lost response after the insert committed.
    } else await route.continue()
  })
  await card.getByRole('button', { name: 'Забронировать' }).click()
  await expect(page.getByRole('alert')).toContainText('Можно повторить тот же запрос')
  await card.getByRole('button', { name: 'Забронировать' }).click()
  await expect(page.getByText(/Бронь подтверждена/)).toBeVisible()
  expect(recordedKeys).toHaveLength(2)
  expect(recordedKeys[0]).toBeTruthy()
  expect(recordedKeys[1]).toBe(recordedKeys[0])
  await expect(page.getByRole('button', { name: 'Стол B-02, Моя бронь' })).toBeVisible()
  const rows = await myBookings(page)
  expect(rows).toHaveLength(1)
  const stranger = await browser.newContext({ baseURL })
  try {
    expect((await stranger.request.get(`${bookingApi}/floors`)).ok()).toBeTruthy()
    expect((await stranger.request.delete(`${bookingApi}/bookings/${rows[0].id}`)).status()).toBe(404)
  } finally {
    await stranger.close()
  }
  await page.reload()
  await page.getByRole('button', { name: /Мои брони/ }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Мои брони', exact: true })).toBeVisible()
  let cancelCalls = 0
  await page.route('**/api/booking/bookings/*', route => {
    if (route.request().method() === 'DELETE') cancelCalls++
    return route.continue()
  })
  const cancel = page.getByRole('button', { name: 'Отменить бронь: Стол B-02' })
  const dialog = page.getByRole('dialog', { name: 'Отменить бронь?' })
  await cancel.click()
  await expect(dialog).toContainText('Стол B-02')
  await expect(dialog).toContainText('10:00–11:00 МСК')
  await expect(dialog.getByRole('button', { name: 'Оставить бронь' })).toBeFocused()
  await dialog.getByRole('button', { name: 'Оставить бронь' }).click()
  await expect(dialog).not.toBeVisible()
  await cancel.click()
  await page.keyboard.press('Escape')
  await expect(dialog).not.toBeVisible()
  expect(cancelCalls).toBe(0)
  expect((await myBookings(page))[0].status).toBe('active')
  await cancel.click()
  await dialog.getByRole('button', { name: 'Да, отменить' }).click()
  await expect(page.getByText('Отменена', { exact: true })).toBeVisible()
  expect(cancelCalls).toBe(1)
})

test('конфликт предложения чата обновляет план, форма работает при отказе чата', async ({ page, browser, baseURL }) => {
  await openPlan(page)
  const slot = { date: '2098-12-10', ...demoTime }
  await page.route('**/api/chat/suggestions', route => route.fulfill({ json: {
    message: 'Нашёл вариант: Озеро.', proposal: { ...slot, floor_id: 1, resource_id: 'R-02' },
  } }))
  await page.getByRole('button', { name: /Переговорная завтра/ }).click()
  await expect(page.getByText('Предложение помощника')).toBeVisible()
  await expect(page.getByLabel('Дата', { exact: true })).toHaveValue(slot.date)
  expect(await myBookings(page)).toHaveLength(0)

  const other = await browser.newContext({ baseURL })
  const floors = await other.request.get(`${bookingApi}/floors`)
  expect(floors.ok()).toBeTruthy()
  const hold = await other.request.post(`${bookingApi}/bookings`, {
    data: { ...slot, resource_id: 'R-02' }, headers: { 'Idempotency-Key': randomUUID() },
  })
  expect(hold.status()).toBe(201)
  try {
    const offer = page.getByRole('region', { name: 'Предложение для бронирования' })
    await offer.getByRole('button', { name: 'Забронировать' }).click()
    await expect(page.getByRole('alert')).toContainText('Это место только что заняли')
    await expect(page.getByRole('button', { name: 'Переговорная Озеро, Занято' })).toBeVisible()
    expect(await myBookings(page)).toHaveLength(0)
  } finally {
    await other.request.delete(`${bookingApi}/bookings/${(await hold.json()).id}`)
    await other.close()
  }
  await page.unroute('**/api/chat/suggestions')
  await page.route('**/api/chat/suggestions', route => route.abort('failed'))
  await page.getByRole('textbox', { name: 'Запрос помощнику' }).fill('Стол завтра')
  await page.getByRole('button', { name: 'Отправить запрос' }).click()
  await expect(page.getByText(/Подбор сейчас недоступен/)).toBeVisible()
  await page.getByRole('button', { name: 'Стол A-03, Свободно' }).click()
  await page.getByRole('button', { name: 'Забронировать' }).click()
  await expect(page.getByText(/Бронь подтверждена/)).toBeVisible()
  await page.getByRole('button', { name: /Мои брони/ }).click()
  await page.getByRole('button', { name: 'Отменить бронь: Стол A-03' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Да, отменить' }).click()
  await expect(page.getByText('Отменена', { exact: true })).toBeVisible()
})

test('состояния плана: загрузка, ошибка, повтор, все места заняты', async ({ page }) => {
  let complete: (() => void) | undefined
  const gate = new Promise<void>(resolve => { complete = resolve })
  await page.route('**/api/booking/availability?**', async route => {
    await gate
    await route.fulfill({ status: 503 })
  }, { times: 1 })
  await page.goto('/')
  try {
    await expect(page.getByText('Проверяем доступность…')).toBeVisible()
  } finally {
    complete?.()
  }
  await expect(page.getByRole('alert')).toContainText('Не удалось загрузить доступность')
  await page.route('**/api/booking/availability?**', async route => {
    const source = await route.fetch()
    const resources: { status: string }[] = await source.json()
    await route.fulfill({ json: resources.map(resource => ({ ...resource, status: 'busy' })) })
  })
  await page.getByRole('button', { name: 'Повторить', exact: true }).click()
  await expect(page.getByText(/все места заняты/)).toBeVisible()
  await expect(page.getByText(/Свободно 0 из 11/)).toBeVisible()
})

test('на телефоне чат подтверждает своё предложение после обновления и выбора другого места на плане', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 560 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await openPlan(page)
  const card = page.getByRole('region', { name: 'Выбранное место' })
  const confirm = card.getByRole('button', { name: 'Забронировать' })
  await expect(card).not.toBeInViewport()
  await page.getByRole('button', { name: 'Стол A-01, Свободно' }).click()
  await expect(confirm).toBeInViewport({ ratio: 1 })
  await card.getByRole('button', { name: 'Снять выбор' }).click()

  let queries = 0
  await page.route('**/api/chat/suggestions', route => {
    queries++
    return route.fulfill({ json: {
      message: 'Нашёл вариант: Облако.',
      proposal: { date: '2098-12-10', start: '14:00', end: '15:00', floor_id: 2, resource_id: 'R-06' },
    } })
  })
  await page.getByRole('button', { name: /Переговорная завтра/ }).click()
  await expect(card.getByText('Предложение помощника')).toBeVisible()
  await expect(card.getByText('Облако', { exact: true })).toBeVisible()
  const offer = page.getByRole('region', { name: 'Предложение для бронирования' })
  const chatConfirm = offer.getByRole('button', { name: 'Забронировать' })
  const planButton = await confirm.boundingBox()
  expect(planButton).not.toBeNull()
  expect(await chatConfirm.boundingBox()).toMatchObject({ x: planButton!.x, width: planButton!.width, height: planButton!.height })
  await expect(chatConfirm).toBeInViewport({ ratio: 1 })
  await page.reload()
  await expect(page.getByText(/Свободно \d+ из 11/)).toBeVisible()
  await page.getByRole('button', { name: 'Стол A-01, Свободно' }).click()
  await expect(card).toContainText('Стол A-01')
  await expect(page.getByText('Нашёл вариант: Облако.', { exact: true })).toBeVisible()
  await page.getByRole('textbox', { name: 'Запрос помощнику' }).fill('подтверждаю')
  await page.getByRole('button', { name: 'Отправить запрос' }).click()
  await expect(page.getByText('Нажмите «Забронировать» под предложением.')).toBeVisible()
  expect(queries).toBe(1)
  expect(await myBookings(page)).toHaveLength(0)
  await chatConfirm.click()
  await expect(page.getByRole('region', { name: 'Помощник' }).getByText(/Бронь подтверждена.*Облако/)).toBeVisible()
  await expect(chatConfirm).toHaveCount(0)
  expect(await myBookings(page)).toEqual([expect.objectContaining({ resource_id: 'R-06', start: '14:00', end: '15:00' })])
})

test('прошедшее время недоступно для брони на плане и в предложении чата', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2098-12-10T12:00:00+03:00'))
  await page.addInitScript(() => sessionStorage.setItem('mesta.chat.offer.v1', JSON.stringify({
    proposal: { floor_id: 1, date: '2098-12-10', start: '10:00', end: '11:00', resource_id: 'A-08' },
    key: 'past-offer', via: 'chat',
  })))
  await openPlan(page)
  await expect(page.getByLabel('Дата', { exact: true })).toHaveValue('2098-12-11')
  await page.getByLabel('Дата', { exact: true }).fill('2098-12-10')
  await expect(page.getByRole('region', { name: 'План офиса' })).toContainText('Начало интервала уже прошло')
  await expect(page.getByRole('button', { name: 'Стол A-08, Свободно' })).toBeDisabled()
  const offer = page.getByRole('region', { name: 'Предложение для бронирования' })
  await expect(offer.getByRole('button', { name: 'Забронировать' })).toBeDisabled()
  await page.getByLabel('Конец', { exact: true }).fill('14:00')
  await page.getByLabel('Начало', { exact: true }).fill('13:00')
  await page.getByRole('button', { name: 'Стол A-08, Свободно' }).click()
  await expect(page.getByRole('region', { name: 'Выбранное место' }).getByRole('button', { name: 'Забронировать' })).toBeEnabled()
  expect(await myBookings(page)).toHaveLength(0)
})

test('реальный OpenRouter и MCP подбирают переговорную, пользователь её подтверждает', async ({ page }) => {
  test.skip(process.env.E2E_LIVE_AI !== '1', 'Требуются настроенные OpenRouter и MCP')
  await openPlan(page)
  const input = page.getByRole('textbox', { name: 'Запрос помощнику' })
  const send = page.getByRole('button', { name: 'Отправить запрос' })
  await input.fill('Найди переговорную завтра')
  await send.click()
  await expect(page.getByText(/Укажите начало и конец/)).toBeVisible({ timeout: 45_000 })
  await expect(page.getByRole('button', { name: 'Забронировать' })).toHaveCount(0)
  await input.fill('С 14:00 до 15:00')
  await send.click()
  const card = page.getByRole('region', { name: 'Выбранное место' })
  await expect(card.getByText('Предложение помощника')).toBeVisible({ timeout: 50_000 })
  await expect(card).toContainText('Переговорная')
  await expect(card).toContainText('14:00–15:00 МСК')
  const tomorrow = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Moscow' })
    .format(new Date(Date.now() + 86_400_000))
  await expect(page.getByLabel('Дата', { exact: true })).toHaveValue(tomorrow)
  expect(await myBookings(page)).toHaveLength(0)
  await card.getByRole('button', { name: 'Забронировать' }).click()
  await expect(page.getByText(/Бронь подтверждена/)).toBeVisible()
  const rows = await myBookings(page)
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ start: '14:00', end: '15:00', kind: 'room', status: 'active' })
  await page.getByRole('button', { name: /Мои брони/ }).click()
  await page.getByRole('button', { name: /Отменить бронь/ }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Да, отменить' }).click()
  await expect(page.getByText('Отменена', { exact: true })).toBeVisible()
})
