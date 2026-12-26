/** Datos del responsable de AlPelo. Se cambian solo aquí. */
export const legal = {
	/** Al registrar la S.A.S., cambiar por la razón social y el NIT. */
	responsible:
		'Josué Rafael Rojas Camposano, persona natural',
	city: 'Bogotá',
	email: 'rotectechnologies@gmail.com',
	updatedAt: { iso: '2026-12-26', label: '26 de diciembre de 2026' },
};

export const legalPages = [
	{ href: '/alpelo/privacidad', label: 'Política de privacidad' },
	{ href: '/alpelo/condiciones', label: 'Condiciones del servicio' },
	{ href: '/alpelo/eliminar-datos', label: 'Cómo eliminar tus datos' },
];

// Un dato pendiente (entre corchetes) detiene el build para que no se publique.
if (/"[^"]*\[[^"]*\][^"]*"/.test(JSON.stringify(legal))) {
	throw new Error('Hay datos legales pendientes entre corchetes en src/data/legal.ts');
}
