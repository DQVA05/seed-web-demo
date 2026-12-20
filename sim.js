// Simulador de la demostración pública (D-31). Solo existe en la copia estática: sustituye
// al backend en el navegador para que el carrito, la búsqueda, los filtros y el panel
// respondan. Nada sale del navegador y nada se guarda en ningún servidor.
// Se carga con `defer` antes que los módulos de la web, así que intercepta fetch a tiempo.
(() => {
	const DATA = window.__DEMO__;
	const BASE = DATA.base;
	const money = DATA.money;
	const byId = new Map(DATA.products.map((p) => [p.id, p]));
	const detailById = new Map(DATA.details.map((p) => [p.id, p]));

	// --- Dinero: mismas reglas que el backend (BigInt, HALF_UP por línea, D-12) ----------
	const scaled = (v) => {
		const [w, f = ''] = String(v).split('.');
		return { units: BigInt(w + f), scale: f.length };
	};
	const round = (units, scale, digits) => {
		if (scale <= digits) return units * 10n ** BigInt(digits - scale);
		const d = 10n ** BigInt(scale - digits);
		return (units + d / 2n) / d;
	};
	const text = (units, digits) => {
		if (digits === 0) return units.toString();
		const t = units.toString().padStart(digits + 1, '0');
		return `${t.slice(0, -digits)}.${t.slice(-digits)}`;
	};
	const lineUnits = (price, q) => {
		const s = scaled(price);
		return round(s.units * BigInt(q), s.scale, money.digits);
	};
	const fmt = (v, maxDigits = money.digits) =>
		new Intl.NumberFormat(money.locale, { minimumFractionDigits: money.digits, maximumFractionDigits: Math.max(maxDigits, money.digits) }).format(v);
	const sameDecimal = (a, b) => {
		const x = scaled(a), y = scaled(b), s = Math.max(x.scale, y.scale);
		return x.units * 10n ** BigInt(s - x.scale) === y.units * 10n ** BigInt(s - y.scale);
	};
	const violation = (q, min, step) =>
		!Number.isInteger(q) || q <= 0 ? 'NOT_POSITIVE' : q < min ? 'BELOW_MINIMUM' : (q - min) % step !== 0 ? 'OFF_STEP' : null;

	function quote(items) {
		let total = 0n;
		const msg = [];
		const lines = items.map(({ productId, quantity, unitPrice }) => {
			const p = byId.get(productId);
			if (!p) return { productId, product: null, quantity, included: false, subtotal: null, issues: [{ type: 'UNAVAILABLE', violation: null, previousUnitPrice: null }] };
			const issues = [];
			if (!p.requestable) issues.push({ type: 'OUT_OF_STOCK', violation: null, previousUnitPrice: null });
			const v = violation(quantity, p.minimumQuantity, p.quantityStep);
			if (v) issues.push({ type: 'INVALID_QUANTITY', violation: v, previousUnitPrice: null });
			if (unitPrice && !sameDecimal(unitPrice, p.unitPrice)) issues.push({ type: 'PRICE_CHANGED', violation: null, previousUnitPrice: unitPrice });
			const included = p.requestable && !v;
			const units = lineUnits(p.unitPrice, quantity);
			const subtotal = included ? text(units, money.digits) : null;
			if (included) {
				total += units;
				const ref = p.sku ? ` (Ref. ${p.sku})` : '';
				const prices = DATA.message.showPrices ? ` × ${fmt(p.unitPrice, 6)} = ${fmt(subtotal)}` : '';
				msg.push(`• ${p.name}${ref} — ${quantity} ${p.saleUnit}${prices}`);
			}
			return { productId, product: p, quantity, included, subtotal, issues };
		});
		const includedCount = lines.filter((l) => l.included).length;
		const totalText = text(total, money.digits);
		const body = `${DATA.message.greeting}\n\n${msg.join('\n')}\n\nTotal estimado: ${fmt(totalText)} ${money.currency}\n\n${DATA.message.closing}`;
		return {
			currency: money.currency,
			currencyDigits: money.digits,
			lines,
			total: totalText,
			includedCount,
			// D-31: sin número, para que WhatsApp deje elegir a quién enviarlo.
			message: includedCount ? { text: body, whatsappUrl: `https://wa.me/?text=${encodeURIComponent(body)}`, compact: false } : null,
		};
	}

	// --- Panel simulado: los cambios viven solo en esta página ---------------------------
	const adminProducts = DATA.details.map((d) => ({ ...byId.get(d.id), status: d.status }));
	const adminDto = (id) => {
		const d = detailById.get(id);
		const p = adminProducts.find((x) => x.id === id);
		return {
			id, sku: d.sku, slug: d.slug, name: d.name, shortDescription: d.shortDescription, description: d.description,
			specifications: d.specifications, unitPrice: d.unitPrice, saleUnit: d.saleUnit, minimumQuantity: d.minimumQuantity,
			quantityStep: d.quantityStep, categorySlug: d.category.slug, brand: d.brand, supplier: d.supplier, status: p.status,
			availabilityNote: d.availabilityNote, images: d.images.map((img, i) => ({ id: `${id}-${i}`, url: img.url, alt: img.alt })),
		};
	};
	const normalize = (s) => (s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

	const json = (status, body) =>
		new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
	const problem = (status, detail) => json(status, { status, detail });

	async function route(method, path, params, body) {
		if (method === 'POST' && path === '/api/quotes/preview') return json(200, quote(JSON.parse(body).items));
		if (path === '/api/admin/session') {
			const user = sessionStorage.getItem('demo.admin');
			return json(200, { authenticated: Boolean(user), username: user });
		}
		if (method === 'POST' && path === '/api/admin/login') {
			const user = new URLSearchParams(String(body)).get('username') || 'demo';
			sessionStorage.setItem('demo.admin', user);
			return json(200, { username: user });
		}
		if (method === 'POST' && path === '/api/admin/logout') {
			sessionStorage.removeItem('demo.admin');
			return new Response(null, { status: 204 });
		}
		if (!sessionStorage.getItem('demo.admin') && path.startsWith('/api/admin/')) return problem(401, 'Inicia sesión para continuar.');
		if (method === 'GET' && path === '/api/admin/products') {
			const q = normalize(params.get('q'));
			const status = params.get('status');
			const items = adminProducts
				.filter((p) => (!status || p.status === status) && (!q || normalize(`${p.name} ${p.sku} ${p.brand}`).includes(q)))
				.sort((a, b) => a.name.localeCompare(b.name, 'es'));
			return json(200, { items, page: 1, size: 50, totalItems: items.length, totalPages: 1 });
		}
		const one = /^\/api\/admin\/products\/([^/]+)(\/status)?$/.exec(path);
		if (one && adminProducts.some((p) => p.id === one[1])) {
			const id = one[1];
			if (method === 'GET' && !one[2]) return json(200, adminDto(id));
			if (method === 'PATCH' && one[2]) {
				adminProducts.find((p) => p.id === id).status = JSON.parse(body).status;
				return json(200, adminDto(id));
			}
			if (method === 'DELETE' && !one[2]) {
				adminProducts.splice(adminProducts.findIndex((p) => p.id === id), 1);
				return new Response(null, { status: 204 });
			}
		}
		if ((method === 'PUT' || method === 'POST') && path.startsWith('/api/admin/products')) {
			return problem(409, 'Esta es una demostración: el formulario funciona, pero los cambios no se guardan.');
		}
		return problem(404, 'No disponible en la demostración.');
	}

	const realFetch = window.fetch.bind(window);
	window.fetch = async (input, init = {}) => {
		const url = new URL(typeof input === 'string' ? input : input.url, location.href);
		let path = url.pathname;
		if (path.startsWith(BASE)) path = path.slice(BASE.length);
		if (url.origin !== location.origin || !path.startsWith('/api/')) return realFetch(input, init);
		await new Promise((r) => setTimeout(r, 150)); // Una pausa breve, como la red.
		return route((init.method ?? 'GET').toUpperCase(), path, url.searchParams, init.body);
	};

	// --- Catálogo: búsqueda, categoría y filtros sobre la cuadrícula de la portada -------
	const here = location.pathname.replace(/index\.html$/, '');
	const params = new URLSearchParams(location.search);
	const grid = document.querySelector('.catalog .grid');
	if ((here === `${BASE}/` || here === BASE) && grid && [...params.keys()].length > 0) {
		const q = normalize(params.get('q')).trim();
		const cat = params.get('categoria');
		const num = (k) => (params.get(k) ? Number(params.get(k)) : null);
		const [minP, maxP, maxMin] = [num('precio_min'), num('precio_max'), num('minimo_max')];
		const match = (p) => {
			const d = detailById.get(p.id);
			const hay = normalize(`${p.name} ${p.shortDescription} ${d?.description ?? ''} ${p.category.name} ${p.brand ?? ''} ${p.sku ?? ''}`);
			return (!q || q.split(/\s+/).every((term) => hay.includes(term))) &&
				(!cat || p.category.slug === cat) &&
				(!params.get('marca') || p.brand === params.get('marca')) &&
				(!params.get('proveedor') || p.supplier === params.get('proveedor')) &&
				(!params.get('unidad') || p.saleUnit === params.get('unidad')) &&
				(minP === null || Number(p.unitPrice) >= minP) &&
				(maxP === null || Number(p.unitPrice) <= maxP) &&
				(maxMin === null || p.minimumQuantity <= maxMin) &&
				(params.get('disponibles') !== '1' || p.requestable);
		};
		const order = params.get('orden');
		const sorters = {
			nombre: (a, b) => a.name.localeCompare(b.name, 'es'),
			precio_asc: (a, b) => Number(a.unitPrice) - Number(b.unitPrice),
			precio_desc: (a, b) => Number(b.unitPrice) - Number(a.unitPrice),
		};
		const items = [...grid.children].map((li) => ({ li, p: byId.get(li.querySelector('[data-favorite]')?.dataset.favorite) }));
		const shown = items.filter((x) => x.p && match(x.p));
		if (sorters[order]) shown.sort((a, b) => sorters[order](a.p, b.p));
		items.forEach((x) => (x.li.hidden = true));
		shown.forEach((x) => {
			x.li.hidden = false;
			grid.append(x.li);
		});
		document.querySelectorAll('.ads, .how-to-buy, [data-row-scroller], .section-title').forEach((n) => (n.hidden = true));
		const category = DATA.categories.find((c) => c.slug === cat);
		const title = params.get('q') ? `Resultados para «${params.get('q')}»` : category ? category.name : params.get('proveedor') ? `Productos de ${params.get('proveedor')}` : 'Todos los productos';
		document.querySelector('#catalog-heading').textContent = title;
		document.title = `${title} · ${DATA.name}`;
		document.querySelector('.catalog__header p').textContent = shown.length === 1 ? '1 producto' : `${shown.length} productos`;
		if (shown.length === 0) {
			const empty = document.createElement('div');
			empty.className = 'empty-state';
			const h = document.createElement('h2');
			h.textContent = 'No encontramos productos';
			const p = document.createElement('p');
			p.textContent = 'Prueba con otras palabras o quita algunos filtros.';
			const a = document.createElement('a');
			a.className = 'button';
			a.href = `${BASE}/`;
			a.textContent = 'Limpiar filtros';
			empty.append(h, p, a);
			grid.after(empty);
		}
		// La categoría elegida, marcada en la barra y en la columna lateral.
		document.querySelectorAll('.category-tile, .side-categories a').forEach((link) => {
			const linkCat = new URL(link.href).searchParams.get('categoria');
			if ((linkCat ?? null) === (cat ?? null) && !params.get('q')) link.setAttribute('aria-current', 'page');
			else link.removeAttribute('aria-current');
		});
		// Los formularios muestran lo que se está aplicando.
		for (const [key, value] of params) {
			document.querySelectorAll(`[data-filters-form] [name="${key}"]`).forEach((field) => {
				if (field.type === 'checkbox') field.checked = value === '1';
				else field.value = value;
			});
		}
		const search = document.querySelector('#q');
		if (search && params.get('q')) search.value = params.get('q');
	}

	// --- Carrito: el aviso de respaldo no puede citar un número que la demo no tiene -----
	const root = document.querySelector('[data-cart-root]');
	if (root) {
		new MutationObserver(() => {
			root.querySelectorAll('p').forEach((p) => {
				if (p.textContent.startsWith('Si WhatsApp no se abre')) {
					p.textContent = 'En esta demostración, WhatsApp se abre sin destinatario: elige tú a quién enviar el mensaje.';
				}
			});
		}).observe(root, { childList: true, subtree: true });
	}
})();
