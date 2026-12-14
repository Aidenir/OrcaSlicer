/**
 * A print time as the desktop shows it: short_time(get_time_dhms(seconds)) of libslic3r/Utils.hpp.
 * Minutes and seconds under an hour; days, hours and minutes, rounded to the minute, above.
 */
export function shortTime(seconds: number): string {
  let rest = Math.max(0, seconds);
  let days = Math.trunc(rest / 86400);
  rest -= days * 86400;
  let hours = Math.trunc(rest / 3600);
  rest -= hours * 3600;
  let minutes = Math.trunc(rest / 60);
  rest -= minutes * 60;
  const secs = Math.trunc(rest);
  if (days + hours > 0 && secs >= 30 && ++minutes === 60) {
    minutes = 0;
    if (++hours === 24) {
      hours = 0;
      ++days;
    }
  }
  if (days > 0) return `${days}d${hours}h${minutes}m`;
  if (hours > 0) return `${hours}h${minutes}m`;
  if (minutes > 0) return `${minutes}m${secs}s`;
  if (secs >= 1) return `${secs}s`;
  return rest > 0 ? '<1s' : '0s';
}
