export const dailyStart = '08:00'

const hours = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Tokyo',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

export function reachedDailyStart(now: Date) {
  return hours.format(now) >= dailyStart
}
