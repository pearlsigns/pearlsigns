// Single source of truth for business details (NAP: name, address, phone).
// Keep these identical to the Google Business Profile listing.
const business = {
  name: 'Pearl Signs Inc.',
  shortName: 'Pearl Signs',
  phoneDisplay: '+1 416 615 0428',
  phoneHref: 'tel:+14166150428',
  phoneSchema: '+1-416-615-0428',
  email: 'pearlsign1@gmail.com',
  street: '190 Silver Star Blvd, Units 15 & 16',
  locality: 'Scarborough',
  city: 'Toronto',
  region: 'ON',
  // TODO: add the postal code here (and it will flow into the schema markup).
  postalCode: '',
  country: 'CA',
  geo: { latitude: 43.8093, longitude: -79.2958 },
  social: {
    facebook: 'https://www.facebook.com/pearlsignsinc/',
    instagram: 'https://www.instagram.com/pearlsigns/',
    linkedin: 'https://www.linkedin.com/in/sivanathan-packiyarajah-70887a259',
  },
};

business.addressDisplay = `${business.street}, ${business.locality} (${business.city}), ${business.region}`;

// LocalBusiness structured data (https://schema.org/LocalBusiness).
business.schema = (siteUrl) => {
  const address = {
    '@type': 'PostalAddress',
    streetAddress: business.street,
    addressLocality: business.locality,
    addressRegion: business.region,
    addressCountry: business.country,
  };
  if (business.postalCode) address.postalCode = business.postalCode;
  return {
    '@type': 'LocalBusiness',
    '@id': `${siteUrl}/#business`,
    name: business.name,
    alternateName: business.shortName,
    description:
      'Custom business sign company in Toronto. In-house design, fabrication, CNC, laser cutting, large format printing, permits and installation of pylon signs, channel letters, LED and neon signs.',
    url: `${siteUrl}/`,
    telephone: business.phoneSchema,
    email: business.email,
    image: `${siteUrl}/images/og/pearl-signs-og.jpg`,
    logo: `${siteUrl}/images/logo.png`,
    address,
    geo: { '@type': 'GeoCoordinates', ...business.geo },
    areaServed: [
      { '@type': 'City', name: 'Toronto' },
      { '@type': 'AdministrativeArea', name: 'Greater Toronto Area' },
      { '@type': 'State', name: 'Ontario' },
    ],
    sameAs: [business.social.facebook, business.social.instagram],
  };
};

module.exports = business;
