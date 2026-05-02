// Calendar booking link injection.
//
// Set CALENDAR_BOOKING_URL to a Cal.com / Calendly / SavvyCal / etc link
// (e.g. https://cal.com/yourname/intro). Whenever a step body contains the
// {{booking.url}} placeholder, it's replaced with this URL. The Retell call
// payload also gets a `booking_url` dynamic variable so AI agents can offer
// it during conversations.
//
// Honors per-campaign override: campaign.bookingUrl wins over the env
// default if both are set.

function bookingUrlFor(campaign) {
  const fromCampaign = campaign && typeof campaign.bookingUrl === "string" ? campaign.bookingUrl.trim() : "";
  if (fromCampaign) return fromCampaign;
  return String(process.env.CALENDAR_BOOKING_URL || "").trim();
}

function injectBookingPlaceholder(text, url) {
  if (!text || !url) return text || "";
  return String(text).replaceAll("{{booking.url}}", url);
}

function isEnabled(campaign) {
  return Boolean(bookingUrlFor(campaign));
}

module.exports = { bookingUrlFor, injectBookingPlaceholder, isEnabled };
