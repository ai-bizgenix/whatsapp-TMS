import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: '/', name: 'TMS Task Management', short_name: 'TMS',
    start_url: '/', scope: '/', display: 'standalone',
    background_color: '#ffffff', theme_color: '#065f46',
    icons: [192, 512].map(size => ({
      src: `/tms-${size}.png`, sizes: `${size}x${size}`, type: 'image/png', purpose: 'any',
    })),
  };
}
