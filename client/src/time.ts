// "09:05": 24-hour, in the reader's own time zone. Built by hand because
// toLocaleTimeString follows the browser's language and would give
// "9:05 AM" to some users.
export function formatTime(iso: string): string {
  const date = new Date(iso);
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}
