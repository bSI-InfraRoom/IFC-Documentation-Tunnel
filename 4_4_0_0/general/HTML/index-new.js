/* index-new.htm SPA shell logic: hash routing, content/sidebar loading,
   link rewriting, inheritance diagrams, search. Requires the DOM ids/classes
   defined in index-new.htm; resolves docs paths relative to this folder. */
		(function () {
			var sidebar = document.querySelector('.sidebar');
			var contentArea = document.querySelector('.content-area');
			var tocGrid = document.querySelector('.toc-grid');
			var sidebarBaseUrl = '';    // Full URL of the document loaded into sidebar
			var contentBaseUrl = '';    // Full URL of the document loaded into content-area

			// Monotonic navigation id. Every render bumps navSeq; async fetch callbacks
			// capture it and bail out when it has moved on, so stale responses can
			// never overwrite the current page.
			var navSeq = 0;

			// Detect if fetch works for local HTML files (file:// protocol blocks fetch)
			var canFetchLocal = location.protocol !== 'file:';

			// Compute the base path relative to the document root (handles sub-path deployments)
			var docRootPath = location.pathname.replace(/\/[^/]*$/, '');
				// Document root URL for resolving absolute paths to relative ones
				var docRootUrl = location.origin + docRootPath + '/';
			var baseFetch = function (path) { return docRootPath + path; };

			// Empty sidebar placeholder (cover, foreword, pages without a toc menu)
			var EMPTY_SIDEBAR = '<div class="credits"><p class="small"></p></div>';

			// Fetch a docs-root-relative path and resolve to its text; rejects on 404.
			function fetchText(path) {
				return fetch(baseFetch('/' + path)).then(function (r) {
					if (!r.ok) throw new Error('Failed to load: ' + path);
					return r.text();
				});
			}

			// Fetch JSON; with a fallback value resolves to it on any failure,
			// without one rejects (for indexes that must exist).
			function fetchJson(path, fallback) {
				return fetch(baseFetch(path)).then(function (r) {
					if (!r.ok) throw new Error(path);
					return r.json();
				}).catch(function () {
					if (fallback === undefined) throw new Error('required index: ' + path);
					return fallback;
				});
			}

			// Poll cond() up to tries times, every ms; run then() once it holds.
			// For scroll actions that must wait for async DOM population.
			function pollUntil(cond, then, tries, every) {
				if (cond()) { then(); return; }
				if (tries > 1) setTimeout(function () { pollUntil(cond, then, tries - 1, every); }, every);
			}

			// Full URL of this shell page without any hash. Shareable "open in
			// new tab" hrefs are built on top of it (shell URL + SPA hash route).
			var shellUrl = location.href.split('#')[0];

			/** True if the href was already rewritten by makeLinksShareable. */
			function isRewrittenHref(href) {
				return href.indexOf(shellUrl + '#') === 0;
			}

			/** True for absolute URLs pointing outside this site. */
			function isExternalHref(href) {
				if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(href)) return false;
				try { return new URL(href).origin !== location.origin; } catch (e) { return true; }
			}

			/**
			 * True if the href targets an HTML page the SPA can render (or the
			 * pane's own document via a bare #fragment). Everything else — raw
			 * downloads like ../../XML/IFC4X4.xsd, ../../EXPRESS/*.exp,
			 * pset/qto *.xml, *.xlsx — is a file, not a route: the browser must
			 * fetch it natively (render, download, or target="_blank").
			 */
			function isHtmlTarget(href) {
				if (href.charAt(0) === '#') return true;
				var path = href.replace(/[#?].*$/, '');
				return /\.html?$/i.test(path);
			}

			/**
			 * True for clicks the browser should handle natively (new tab /
			 * new window / background tab): modifier click or non-primary button.
			 */
			function wantsNativeOpen(event) {
				return event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey;
			}

			/**
			 * Build the SPA hash route for a doc-root-relative page (plus optional
			 * in-page fragment). navigateTo sets this as location.hash; toShellUrl
			 * prefixes it with the shell URL to form the full shareable URL that a
			 * new tab or new window must load.
			 */
			function spaHash(rootPath, frag) {
				return '#' + encodeURIComponent(rootPath + (frag ? '#' + frag : ''));
			}

			function toShellUrl(rootPath, frag) {
				return shellUrl + spaHash(rootPath, frag);
			}

			/**
			 * Make every local link in a container shareable: rewrite a[href] and
			 * area[href] to a full shell SPA URL (see toShellUrl). Injected pane
			 * content keeps its original relative hrefs (e.g.
			 * "../../ifc.../lexical/x.htm"), which the browser resolves against
			 * the shell page URL — fine for intercepted left clicks (resolved via
			 * normalizeHref) but broken for everything the browser resolves
			 * natively: middle click, ctrl/shift click, "Open link in
			 * new tab/window", copy link address. Those produced 404s because the
			 * relative path escaped the docs tree. Rewritten hrefs work natively
			 * everywhere, under file:// and http(s):// alike; plain left clicks on
			 * them stay same-document hash navigations, so handleHashNavigation
			 * remains the single render path. Also strips the frameset-era target
			 * attributes: injected pages have no "info"/"index" frames to target,
			 * and an unknown target would make the browser open a new tab on a
			 * plain click.
			 */
			function makeLinksShareable(container) {
				if (!container) return;
				var links = container.querySelectorAll('a[href], area[href]');
				for (var i = 0; i < links.length; i++) {
					var el = links[i];
					var raw = el.getAttribute('href');
					if (!raw || /^\s*(?:javascript|mailto|tel):/i.test(raw)) continue;
					if (isRewrittenHref(raw)) continue; // idempotent across re-runs
					if (isExternalHref(raw)) continue; // external: native new tab is correct
					if (!isHtmlTarget(raw)) {
						// Raw-file link (.xsd/.exp/.xml/.xlsx/…): not an SPA route —
						// leave it native (render/download/target preserved). Only
						// fix the base: injected pages resolve relative hrefs
						// against the shell URL, not the loaded page's URL, so
						// absolutize against the pane's own document.
						if (raw.charAt(0) !== '#') {
							var fileBase = el.closest('.sidebar') ? sidebarBaseUrl
								: el.closest('.content-area') ? contentBaseUrl
								: docRootUrl;
							if (fileBase) {
								try { el.setAttribute('href', new URL(raw, fileBase).href); } catch (e) {}
							}
						}
						continue;
					}
					var fragMatch = /#(.+)$/.exec(raw);
					var frag = fragMatch ? fragMatch[1] : '';
					var rootPath = normalizeHref(raw, el);
					if (!rootPath && frag) {
						// Fragment-only href: the target is the pane's own loaded page.
						var paneBase = el.closest('.sidebar') ? sidebarBaseUrl
							: el.closest('.content-area') ? contentBaseUrl : '';
						if (paneBase) rootPath = normalizeHref(paneBase, el);
					}
					if (!rootPath) continue;
					el.setAttribute('href', toShellUrl(rootPath, frag));
					el.removeAttribute('target');
				}
			}

			/**
			 * Strip the deployment root prefix from a URL pathname, yielding a
			 * document-root-relative path. Returns null when the pathname lives
			 * outside the docs tree (so callers can fall back instead of slicing
			 * garbage when indexOf misses).
			 */
			function toRootRelative(pathname) {
				if (docRootPath) {
					var i = pathname.indexOf(docRootPath);
					if (i < 0) return null;
					pathname = pathname.substring(i + docRootPath.length);
				}
				return pathname.replace(/^\//, '');
			}

			/**
			 * Resolve an href (raw, any form: relative, /root-absolute, absolute
			 * URL, bare #fragment) to a document-root-relative path, fragment
			 * dropped. Resolves relative hrefs against the pane's loaded document
			 * URL (sidebarBaseUrl / contentBaseUrl) when known, else the doc root.
			 */
			function normalizeHref(href, linkEl) {
				href = href.replace(/\\/g, '/');
				var base = docRootUrl;
				if (linkEl && !/^[a-z][a-z0-9+.-]*:\/\//i.test(href) && href.charAt(0) !== '/') {
					if (linkEl.closest('.sidebar') && sidebarBaseUrl) base = sidebarBaseUrl;
					else if (linkEl.closest('.content-area') && contentBaseUrl) base = contentBaseUrl;
				}
				try {
					var p = toRootRelative(new URL(href, base).pathname);
					if (p !== null) return p;
				} catch (e) {}
				return href.split('#')[0];
			}

			/**
			 * Given a content page href, determine the corresponding toc-*.htm path.
			 */
			function resolveTocPath(contentHref) {
				var href = normalizeHref(contentHref);

				if (/^(cover|toc|foreword|introduction|bibliography|doc_index)\.htm$/i.test(href)) {
					return null;
				}

				// schema/ifcXXXXX/... -> chapter toc via the folder map below.
				// Docs-folder -> chapter map, grouped by chapter (a folder belongs
				// to exactly one chapter's toc; lookup below).
				var chapterFolders = {
					5: ['ifckernel', 'ifcproductextension', 'ifcdatetimeresource',
					     'ifcpresentationdefinitionresource', 'ifcpresentationappearanceresource',
					     'ifccontrolresource', 'ifccontrolextension', 'ifcprocessextension'],
					6: ['ifcsharedbldgelements', 'ifcsharedbldgserviceelements', 'ifcsharedcomponentelements',
					     'ifcsharedfacilitieselements', 'ifcsharedmgmtelements',
					     'ifcsharedinfrastructureelements'],
					7: ['ifcarchitecturedomain', 'ifcbuildingcontrolsdomain', 'ifcelectricaldomain',
					     'ifchvacdomain', 'ifcplumbingfireprotectiondomain', 'ifcportsandwaterwaysdomain',
					     'ifctransportationdomain', 'ifcgeotechnicaldomain', 'ifcworkconstructionresource',
					     'ifcconstructionmgmtdomain', 'ifcraildomain', 'ifcroaddomain',
					     'ifcstructuralanalysisdomain', 'ifcstructuralelementsdomain', 'ifctunneldomain'],
					8: ['ifcgeometryresource', 'ifcmaterialresource', 'ifcmeasureresource',
					     'ifcpredefinedresource', 'ifcapprovalresource', 'ifcconstraintresource',
					     'ifcpresentationorganizationresource', 'ifcrepresentationresource',
					     'ifcstructuralloadresource', 'ifctopologyresource', 'ifcgeometricmodelresource',
					     'ifcactorresource', 'ifcapplicationresource', 'ifccostresource',
					     'ifcexternalreferenceresource', 'ifcgeometricconstraintresource', 'ifcprofileresource',
					     'ifcpropertyresource', 'ifcquantityresource', 'ifcreferenceresource',
					     'ifcroutingresource', 'ifcsurfacestylingresource', 'ifctextualidentifierresource',
					     'ifctranslationresource', 'ifcunitresource', 'ifcus3dacceptancancresource',
					     'ifcutilityresource']
				};
				var m = href.match(/^schema\/([a-z]+)\//i);
				if (m) {
					var folder = m[1].toLowerCase();
					for (var ch in chapterFolders) {
						if (chapterFolders[ch].indexOf(folder) !== -1) return 'schema/toc-' + ch + '.htm';
					}
				}

				// schema/chapter-N.htm or schema/chapter-N (without .htm)
				m = href.match(/^(?:schema\/)?chapter-(\d+)/i);
				if (m) return 'schema/toc-' + m[1] + '.htm';

				// annex/annex-X.htm or annex-b.htm (bare filename from sidebar toc links)
				m = href.match(/^(?:annex\/)?annex-([a-f])\.htm$/i);
				if (m) return 'annex/toc-' + m[1] + '.htm';

				// annex-X/something.htm (and annex/annex-X/...) for any annex sub-page
				m = href.match(/^(?:annex\/)?annex-([a-f])\/(.*)$/i);
				if (m) return 'annex/toc-' + m[1] + '.htm';

				// Deeply nested: annex/annex-d/... or annex/annex-b/en/...
				m = href.match(/^(annex)\/[^/]+\/(.*)$/i);
				if (m) {
					var firstSub = m[2].split('/')[0];
					return 'annex/toc-' + firstSub.charAt(0).toLowerCase() + '.htm';
				}

				return null;
			}

			/**
			  * Load a toc file into the sidebar via fetch.
			  * Returns a promise that resolves when the sidebar DOM is populated.
			  */
			function loadSidebar(tocPath, nav) {
				if (!tocPath) {
					sidebarBaseUrl = '';
					sidebar.innerHTML = EMPTY_SIDEBAR;
					return Promise.resolve();
				}
				sidebarBaseUrl = location.origin + docRootPath + '/' + tocPath;
				sidebar.innerHTML = '<div class="loading">Loading...</div>';
				return fetchText(tocPath)
					.then(function (html) {
						if (nav !== navSeq) return; // superseded by a newer navigation
						var parser = new DOMParser();
						var doc = parser.parseFromString(html, 'text/html');
						var menu = doc.querySelector('.menu');
						if (menu) {
							sidebar.innerHTML = '<div class="menu">' + menu.innerHTML + '</div>';
							// Sidebar hrefs are relative to schema/toc-#.htm; make them
							// shareable so native new-tab/copy-link resolves correctly.
							makeLinksShareable(sidebar);
						} else {
							sidebar.innerHTML = EMPTY_SIDEBAR;
						}
					})
					.catch(function () {
						if (nav !== navSeq) return;
						sidebar.innerHTML = EMPTY_SIDEBAR;
					});
			}

			/**
			 * Load a toc file into the sidebar via iframe (file:// fallback).
			 * The wrapper div handles scrolling, the iframe has no scroll.
			 */
			function loadSidebarIframe(tocPath) {
				if (!tocPath) {
					sidebar.innerHTML = EMPTY_SIDEBAR;
					return;
				}
				// Account for the iframe's internal body default margin (8px) by sizing the iframe slightly smaller
				// name="index" matches the frameset name the content pages address in
				// their parent.index.location.replace(toc-#.htm#section) stubs, so the
				// sidebar follows the content where cross-frame access is allowed.
				// No sandbox: a sandboxed frame cannot navigate sibling frames, which
				// would kill every target="info" toc link, and under file:// it also
				// cannot load the local ifc-styles.css (unstyled sidebar). Under
				// file:// every cross-frame script access throws anyway (per-file
				// opaque origins), so sandboxing adds no protection here.
				sidebar.innerHTML = '';
				var iframe = document.createElement('iframe');
				iframe.src = tocPath;
				iframe.name = 'index';
				iframe.style.cssText = 'width:100%;height:100%;border:none; overflow: auto;display: block;';
				sidebar.appendChild(iframe);
				iframe.onload = function () {
					var iframeDoc = iframe.contentDocument;
					if (iframeDoc) {
						var menu = iframeDoc.querySelector('.menu');
						if (menu) {
							// Remove default margins/padding from the iframe's body to prevent double scrollbars
							iframeDoc.body.style.margin = '0';
							iframeDoc.body.style.padding = '0';
							menu.style.boxSizing = "border-box";
							menu.style.width = "calc(100% - 3px)";
						}
					}
				};
			}

			/**
			 * Replace image map inheritance diagrams with CSS-based tiered diagrams.
			 * Uses pre-computed inheritance-index.json (parent mapping) and
			 * inheritance-siblings.json (sibling/child mapping).
			 */
			var inheritanceIndex = null;
			var inheritanceSiblings = null;
			var entityPathIndex = null;
				var abstractEntities = null;
			var deprecatedEntities = null;

			function loadInheritanceIndex(callback) {
				if (inheritanceIndex && inheritanceSiblings) {
					callback();
					return;
				}
				Promise.all([
					fetchJson('/assets/js/inheritance-index.json'),
					fetchJson('/assets/js/inheritance-siblings.json'),
					fetchJson('/assets/js/entity-path-index.json?v=' + Date.now(), {}),
					fetchJson('/assets/js/abstract-entities.json', []),
					fetchJson('/assets/js/deprecated-entities.json', [])
				]).then(function (data) {
					inheritanceIndex = data[0];
					inheritanceSiblings = data[1];
					entityPathIndex = data[2] || {};
					abstractEntities = data[3] || [];
					deprecatedEntities = data[4] || [];
					callback();
				}).catch(function () {
					// If JSON files fail to load, fall back to image map parsing
					inheritanceIndex = null;
					inheritanceSiblings = null;
					entityPathIndex = {};
					abstractEntities = [];
					deprecatedEntities = [];
					callback();
				});
			}

			function getCurrentEntityName() {
				// Extract entity name from the page title, e.g. "6.1.3.1 IfcBeam - IFC4.3.1.0 Documentation" -> "IfcBeam"
				var title = document.title;
				var match = title.match(/(\d+\.\d+\.\d+\.\d+\s+)?(Ifc\w+)/);
				return match ? match[2] : '';
			}

			function replaceInheritanceImageMaps() {
				// Indexes unavailable (their JSON failed to load): leave the original
				// image maps in place — everything below depends on them.
				if (!inheritanceIndex || !inheritanceSiblings) return;
				var detailsList = contentArea.querySelectorAll('details');
				for (var d = 0; d < detailsList.length; d++) {
					var summary = detailsList[d].querySelector('summary');
					if (!summary) continue;
					if (summary.textContent.indexOf('Entity inheritance') === -1) continue;
					var img = detailsList[d].querySelector('img[usemap]');
					if (!img) continue;

					var mapName = img.getAttribute('usemap').replace('#', '');
					var map = contentArea.querySelector('map[name="' + mapName + '"]');
					if (!map) continue;

					// Extract area data from the map. Root entities (IfcActorRole,
					// …) ship an EMPTY map with their single-box PNG — that's fine:
					// the chain below then holds only the entity itself, and
					// findEntityHref resolves its link from the path index.
					var areas = map.querySelectorAll('area[href]');

					// Build a name-to-raw-href map from the image map areas.
					// These are the original relative hrefs that resolve correctly
					// against the current page URL (contentBaseUrl).
					var areaHrefMap = Object.create(null);
					for (var a = 0; a < areas.length; a++) {
						var altName = areas[a].getAttribute('alt');
						var areaHref = areas[a].getAttribute('href');
						if (altName && areaHref) {
							areaHrefMap[altName] = areaHref;
						}
					}

					// Build the inheritance chain from the areas
					var currentEntity = getCurrentEntityName();
					if (!currentEntity) continue; // not an entity page — keep raw image map
					var chain = [];
					var child = inheritanceIndex[currentEntity];
					var i = 0;
					var currentRawHref = '';
					while (child) {
						var href = '';
						for (i; i < areas.length; i++) {
							var area = areas[i];
							var alt = area.getAttribute('alt');
							if (alt === child) {
								href = area.getAttribute('href');
								break;
							}
						}

						chain.unshift({ rawHref: href, name: child });
						child = inheritanceIndex[child];
						i++;
					}
					// Use the first area's href as the current entity's relative path
					// (no areas on root entities — the path index covers it).
					currentRawHref = areas.length ? areas[0].getAttribute('href') : '';
					chain.push({ rawHref: currentRawHref, name: currentEntity });
					var currentSiblings = inheritanceSiblings[currentEntity];
					// Always add a child to force the child tier to render. Root entities
					// have no parent to walk, so i never reaches areas.length here.
					if (currentSiblings && currentSiblings.length !== 0) {
						chain.push({ rawHref: currentRawHref, name: currentSiblings[0] });
					}

					// Build the tiered diagram HTML using the sibling index
					var tierHtml = '<ol class="tier">';
					var children = [];
					for (var j = 0; j < chain.length; j++) {
						var ent = chain[j];
						var entName = ent.name;
						var cls = '';
						var isAbstract = abstractEntities && abstractEntities.indexOf(entName) !== -1;
						if (j === 0) cls = (isAbstract ? 'abstract ' : '') + 'ancestor';
						if (entName === currentEntity) cls = 'ancestor current' + (isAbstract ? ' abstract' : '');

						var arrow = (j === 0) ? '' : '<svg class="arrow-up" viewBox="0 0 10 20" width="10" height="20"><path d="M1,10 L5,4 L9,10" fill="none" stroke="#1976d2" stroke-width="2"/><line x1="5" y1="3" x2="5" y2="19" stroke="#1976d2" stroke-width="2"/></svg>';

						// Reorder: current entity (entName) should be leftmost
						if (entName !== children[0]) {
							var idx = children.indexOf(entName);
							if (idx !== -1) {
								children.splice(idx, 1);
								children.unshift(entName);
							} else {
								children.unshift(entName);
							}
						}

						tierHtml += '<li>' + arrow + '<ul class="classes classes-in-chain">';
						for (var k = 0; k < children.length; k++) {
							var sib = children[k];
							var sibCls = '';
							if (sib === entName) {
								sibCls = cls;
							} else if (deprecatedEntities && deprecatedEntities.indexOf(sib) !== -1) {
								sibCls = 'deprecated';
							} else if (abstractEntities && abstractEntities.indexOf(sib) !== -1) {
								sibCls = 'abstract';
							}

							// Find href for sibling — all siblings use the same resolution
							var sibHref = findEntityHref(sib, chain, j, currentRawHref, areaHrefMap);

							tierHtml += '<li class="' + sibCls + '"><a href="' + sibHref + '">' + sib + '</a></li>';
						}
						tierHtml += '</ul></li>';
						// Next tier shows the current entity's siblings (peers), from
						// the siblings index; fall back to just the entity itself.
						children = inheritanceSiblings[entName] ? inheritanceSiblings[entName].slice() : [];
						if (children.length === 0) {
							children = [entName];
						}
					}
					tierHtml += '</ol>';

					// Replace the image map with the tiered diagram
					var wrapper = img.parentNode;
					var newDiv = document.createElement('div');
					newDiv.innerHTML = tierHtml;
					var tierEl = newDiv.firstChild;

					wrapper.parentNode.insertBefore(tierEl, wrapper);
					wrapper.parentNode.removeChild(wrapper);

					// Also remove the map element
					map.parentNode.removeChild(map);
					break; // one inheritance diagram per page
				}
			}

			function findEntityHref(entityName, chain, currentLevel, currentRawHref, areaHrefMap) {
				// Use the entity-path-index for the definitive path
				if (entityPathIndex && entityPathIndex[entityName]) {
					var entityPath = entityPathIndex[entityName];
					// Resolve relative to doc root URL to get correct path
					if (docRootUrl) {
						var fullUrl = new URL(entityPath, docRootUrl).href;
						return fullUrl;
					}
					return entityPath;
				}
				// Try the area href map — uses the original relative href
				if (areaHrefMap && areaHrefMap[entityName]) {
					return areaHrefMap[entityName];
				}
				// Try to find the entity in the chain (use rawHref for correct relative path)
				for (var i = 0; i < chain.length; i++) {
					if (chain[i].name === entityName) return chain[i].rawHref;
				}
				// Fall back: use the current entity's raw href directory
				if (currentRawHref) {
					var curDir = currentRawHref.replace(/\/[^/]+\.htm$/, '');
					return curDir + '/' + entityName.toLowerCase() + '.htm';
				}
				return '';
			}

			/**
			 * Load a content page into the main area via fetch.
			 */
			function loadContent(href, nav, frag) {
				contentBaseUrl = location.origin + docRootPath + '/' + href;
				contentArea.innerHTML = '<div class="loading">Loading...</div>';
				fetchText(href)
					.then(function (html) {
						if (nav !== navSeq) return; // superseded by a newer navigation
						var parser = new DOMParser();
						var doc = parser.parseFromString(html, 'text/html');

						// Sidebar anchor this page expects, from its own frameset stub
						// parent.index.location.replace("toc-6.htm#6.1.3.1") — also used
						// as the document title's section-number prefix.
						var sidebarAnchor = extractSidebarAnchor(html);

						if (doc.title) {
							document.title = sidebarAnchor ? sidebarAnchor + ' ' + doc.title : doc.title;
						}

						// Apply counter-reset from the loaded page's body style so h4.num::before shows correct section numbers
						var counterMatch = html.match(/counter-reset:\s*index1\s+(\d+)\s+index2\s+(\d+)\s+index3\s+(\d+)\s+index4\s+(\d+)\s+index5\s+(\d+)/i);
						if (counterMatch) {
							contentArea.style.counterReset = 'index1 ' + counterMatch[1] + ' index2 ' + counterMatch[2] + ' index3 ' + counterMatch[3] + ' index4 ' + counterMatch[4] + ' index5 ' + counterMatch[5];
						}

					// Clone body content and strip <script> tags to prevent
						// embedded navigation scripts (parent.index.location.replace) from running.
						// Also strip <noscript>: DOMParser parses with scripting disabled, so
						// noscript bodies become real element nodes that would render (e.g.
						// cover.htm's "enable JavaScript" banner) inside the SPA.
						var bodyClone = doc.body ? doc.body.cloneNode(true) : null;
						if (bodyClone) {
							var junk = bodyClone.querySelectorAll('script, noscript');
							junk.forEach(function (s) { s.parentNode.removeChild(s); });
						}
						contentArea.innerHTML = bodyClone ? bodyClone.innerHTML : '';

						// Resolve image src to absolute URLs so the browser doesn't need to resolve them
						var imgs = contentArea.querySelectorAll('img[src]');
						for (var i = 0; i < imgs.length; i++) {
							var src = imgs[i].getAttribute('src');
							if (/^[a-z]+:\/\//i.test(src)) continue;
							try { imgs[i].setAttribute('src', new URL(src, contentBaseUrl).href); } catch(e) {}
						}

						// Rewrite local links to shareable shell SPA URLs so
						// middle-click / "Open in new tab" / copy-link work (the raw
						// relative hrefs would resolve against the shell and 404).
						makeLinksShareable(contentArea);

						// Cache extracted body text for search snippet generation
						textCache.set(href, stripHtml(html));

						// Replace image map inheritance diagrams with CSS tiered diagrams
						loadInheritanceIndex(function () {
							if (nav !== navSeq) return; // page changed while indexes loaded
							replaceInheritanceImageMaps();
							// The tiered inheritance diagrams inject fresh anchors —
							// rewrite them shareable too.
							makeLinksShareable(contentArea);
							// Scroll sidebar to the current section after everything is rendered
							scrollToSidebarAnchor(sidebarAnchor);
							// Scroll content to any target fragment (bibliography entries etc.)
							scrollToContentAnchor(frag);
						});
					})
					.catch(function (err) {
						if (nav !== navSeq) return;
						contentArea.innerHTML = '<div class="error">Error: ' + err.message + '</div>';
					});
			}


			/**
			 * Extract the sidebar anchor ID from a loaded content page.
			 * The original pages contain: parent.index.location.replace("toc-6.htm#6.1.3.1")
			 * We extract the "6.1.3.1" part.
			 */
			function extractSidebarAnchor(html) {
				var m = html.match(/parent\.index\.location\.replace\([^)]*#(\d+\.\d+\.\d+\.\d+)/i);
				if (m) return m[1].trim();
				return null;
			}

			/**
			 * Scroll the sidebar so the element with the given id is visible.
			 * Escapes dots in the ID for valid CSS selector syntax.
			 * Retries until the element appears (sidebar may still be loading).
			 */
			// Locate a toc section anchor. Scoped to the sidebar: section ids like
			// "6.1.3.1" can also occur in content, and a document-wide
			// getElementById would be a coin flip.
			function findSidebarAnchor(anchorId) {
				return (window.CSS && CSS.escape)
					? sidebar.querySelector('#' + CSS.escape(anchorId))
					: document.getElementById(anchorId);
			}

			function scrollToSidebarAnchor(anchorId) {
				if (!anchorId) return;
				pollUntil(function () { return !!findSidebarAnchor(anchorId); },
					function () {
						var el = findSidebarAnchor(anchorId);
						if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
					}, 30, 100); // 3s max — sidebar may still be loading
			}

			/**
			 * Scroll the content area so the element with the given id/name is visible.
			 * Used for in-content citation links like bibliography.htm#iso-10303-42.
			 */
			function scrollToContentAnchor(frag) {
				if (!frag) return;
				var esc;
				try { esc = (window.CSS && CSS.escape) ? CSS.escape(frag) : frag.replace(/[^\w.-]/g, ''); } catch (e) { return; }
				var target = null;
				try {
					target = contentArea.querySelector('[id="' + esc + '"], [name="' + esc + '"]');
				} catch (e) {}
				if (target) target.scrollIntoView({ block: 'center', behavior: 'smooth' });
			}

			/**
			 * Navigate to a page by updating the URL hash. Rendering is left to
			 * handleHashNavigation via the hashchange event, so clicks and browser
			 * back/forward always take the exact same path and load exactly once.
			 * The browser history *is* the navigation history — no parallel stack.
			 */
			function navigateTo(href, frag) {
				var m = /#(.+)$/.exec(String(href));
				if (m) frag = frag || m[1];
				var resolvedHref = normalizeHref(href, null);
				// Carry any target fragment (e.g. bibliography.htm#RFC-3986 citations)
				// inside the encoded hash so handleHashNavigation can scroll to it.
				var newHash = spaHash(resolvedHref, frag);
				if (window.location.hash === newHash) {
					// Hash unchanged → no hashchange will fire → render directly.
					renderPage(resolvedHref, frag);
					return;
				}
				window.location.hash = newHash;
			}

			/**
			 * The single render path for both clicks and hash navigation.
			 * A null tocPath means "no sidebar" (cover, foreword, templates, …) —
			 * it must never block rendering of the content itself.
			 */
			function renderPage(href, frag) {
				var nav = ++navSeq;
				var tocPath = resolveTocPath(href);
				if (canFetchLocal) {
					loadContent(href, nav, frag);
					loadSidebar(tocPath, nav);
				} else {
					// file:// fallback: plain named iframes (docRootPath makes the src
					// correct), mirroring the original frameset:
					// - name="info" lets the toc pages' target="info" links and the
					//   content pages' own cross-references navigate this frame natively.
					//   A sandbox (any value) blocks navigating sibling frames — every
					//   sidebar and content link would be dead — and under file:// it
					//   also blocks loading the local ifc-styles.css.
					// - No sandbox also means scripting is enabled, so the <noscript>
					//   "enable JavaScript" banner in cover.htm stays hidden.
					// - Hijack risk is nil under file://: every cross-frame script
					//   access (parent.index…, details-shim) throws SecurityError due
					//   to per-file opaque origins; the stubs die silently.
					contentArea.innerHTML = '';
					var frame = document.createElement('iframe');
					frame.src = docRootPath + '/' + href + (frag ? '#' + frag : '');
					frame.name = 'info';
					frame.style.cssText = 'width:100%;height:100%;border:none;';
					contentArea.appendChild(frame);
					loadSidebarIframe(tocPath);
				}
				// Search is not tracked in history — always hide search results on nav
				hideSearchPanel();
			}

			function hideSearchPanel() {
				if (searchResultsPanel) searchResultsPanel.style.display = 'none';
				searchActive = false;
				setDefaultContentVisible(true);
			}

			// Show/hide the shell's default landing content (the hint paragraph and
			// tunnel image); navigation and the search panel replace it.
			function setDefaultContentVisible(visible) {
				var dc = getDefaultContent();
				if (!dc.p && !dc.img) return;
				var mode = visible ? '' : 'none';
				if (dc.p) dc.p.style.display = mode;
				if (dc.img) dc.img.style.display = mode;
			}

			/**
			 * Fetch a link/*.htm frameset stub and resolve the content page it embeds.
			 * Resolves to a document-root-relative path, or null if no frame is found.
			 */
			function resolveLinkRedirect(path) {
				return fetchText(path)
					.then(function (html) {
						var parser = new DOMParser();
						var doc = parser.parseFromString(html, 'text/html');
						var infoFrame = doc.querySelector('frame[name="info"]');
						var redirectSrc = '';
						if (infoFrame) redirectSrc = infoFrame.getAttribute('src');
						else {
							var firstFrame = doc.querySelector('frame[src]');
							if (firstFrame) redirectSrc = firstFrame.getAttribute('src');
						}
						if (!redirectSrc) return null;
						return normalizeHref(new URL(redirectSrc, docRootUrl + path).href);
					});
			}

			/**
			 * Single delegated click handler for every pane (top bar, sidebar,
			 * content links and image-map areas). Registered once on document, so
			 * injected content needs no re-attaching.
			 *
			 * makeLinksShareable has already rewritten local hrefs to shell SPA
			 * URLs, so plain clicks on them are same-document hash navigations that
			 * flow natively through hashchange → handleHashNavigation (the single
			 * render path) — including link/ redirect stubs, which
			 * handleHashNavigation resolves. Anything still un-rewritten (an
			 * injection edge case) is resolved here through the same hash route.
			 * Native browser handling is left for: modifier/non-primary clicks
			 * (new tab/window opens the full shareable URL), external links, and
			 * the rewritten links themselves.
			 */
			document.addEventListener('click', function (event) {
				if (event.defaultPrevented) return;
				var el = event.target.closest && event.target.closest('a[href], area[href]');
				if (!el) return;
				if (wantsNativeOpen(event)) return;
				var rawHref = el.getAttribute('href');
				if (isExternalHref(rawHref) || isRewrittenHref(rawHref)) return;
				// Raw-file links (.xsd/.exp/.xml/.xlsx) are not routes — let the
				// browser fetch them natively (honors target, e.g. new tab).
				if (!isHtmlTarget(rawHref)) return;
				event.preventDefault();
				var fragMatch = /#(.+)$/.exec(rawHref);
				navigateTo(normalizeHref(rawHref, el), fragMatch ? fragMatch[1] : '');
			});

			/**
			 * Handle initial page load and hash changes (back/forward).
			 * This is the single navigation/render path: navigateTo() only updates
			 * the hash, so clicks and back/forward behave identically and never
			 * double-load. Any page renders regardless of whether it has a sidebar.
			 */
			function handleHashNavigation() {
				var hash = window.location.hash.replace(/^#/, '');
				if (!hash) {
					// No hash (initial load, or back past the first entry) — render the
					// cover without rewriting the URL.
					renderPage('cover.htm');
					return;
				}

				// Parse path from hash
				var path = hash;
				try {
					path = decodeURIComponent(path);
				} catch (e) { /* malformed percent-encoding — keep raw */ }
				// Split off any target fragment (navigateTo encodes it inside the hash,
				// e.g. #bibliography.htm%23iso-10303-42 → bibliography.htm#iso-10303-42)
				var frag = '';
				var hashIdx = path.indexOf('#');
				if (hashIdx >= 0) {
					frag = path.substring(hashIdx + 1);
					path = path.substring(0, hashIdx);
				}
				// Strip docRootPath prefix (e.g., repo name on GitHub Pages)
				// Use docRootPath here (pathname-only) since path is already a relative pathname
				if (docRootPath && path.indexOf(docRootPath) === 0) {
					path = path.substring(docRootPath.length);
				}
				path = path.replace(/^\//, '');
				if (path === 'index-new.htm') path = 'cover.htm';

				// Resolve link/ redirect pages to their actual content paths so the URL
				// and rendering match what the click path would have produced.
				if (canFetchLocal && /^link\/.*\.htm$/i.test(path)) {
					var nav = ++navSeq;
					resolveLinkRedirect(path).then(function (resolved) {
						if (nav !== navSeq) return; // user navigated on while resolving
						if (resolved) {
							// Swap the stale redirect-stub entry for the real target so
							// back/forward never re-traverses the stub. replaceState is
							// used (not location.replace) because it does NOT fire
							// hashchange — this function is already running.
							try {
								history.replaceState(null, '', '#' + encodeURIComponent(resolved));
							} catch (e) { /* leave stale hash; render anyway */ }
							path = resolved;
						}
						renderPage(path, frag);
					}).catch(function () {
						if (nav !== navSeq) return;
						renderPage(path, frag);
					});
					return;
				}

				renderPage(path, frag);
			}

			// Listen for hash changes (browser back/forward)
			window.addEventListener('hashchange', handleHashNavigation);

			// --- Search ---
			var searchInput = document.getElementById('search-input');
			var searchResultsPanel = document.getElementById('search-results-panel');
			var searchResults = document.getElementById('search-results');
			var searchActive = false;
			// Cache for full page text extracted from loaded HTML (lazy snippet source)
			var textCache = new Map();

			function stripHtml(html) {
				var text = html.replace(/<script[\s\S]*?<\/script>/gi, '')
					.replace(/<noscript[\s\S]*?<\/noscript>/gi, '')
					.replace(/<style[\s\S]*?<\/style>/gi, '')
					.replace(/<!\-\-[\s\S]*?\-\->/g, '');
				text = text.replace(/<\/?(?:p|div|tr|li|h[1-6]|br|section|details|summary|blockquote|ul|ol)[^>]*>/gi, '\n')
					.replace(/<[^>]+>/g, ' ');
				text = text.replace(/&nbsp;/g, ' ')
					.replace(/&lt;/g, '<')
					.replace(/&gt;/g, '>')
					.replace(/&quot;/g, '"')
					.replace(/&amp;/g, '&');
				return text.replace(/\s+/g, ' ').trim();
			}
			// Track default content references (may be recreated by navigation)
			function getDefaultContent() {
				var p = contentArea ? contentArea.querySelector('p') : null;
				var img = contentArea ? contentArea.querySelector('.tunnel-bg') : null;
				return { p: p, img: img };
			}

			function escapeHtml(str) {
				return str.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
			}

			function searchIndex(query) {
				var idx = window.__SEARCH_INDEX__;
				if (!idx || !query || query.length < 2) return [];
				var terms = query.toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(/\s+/).filter(Boolean);
				var tokenMap = idx.tokens;
				var pages = idx.pages;
				var pageIds = pages.ids;

				// Find all tokens containing this term (containment matching)
				function findMatchingTokens(term) {
					var matched = [];
					for (var tok in tokenMap) {
						if (tok.indexOf(term) !== -1) matched.push(tok);
					}
					return matched;
				}

				var candidates = null;
				for (var t = 0; t < terms.length; t++) {
					var matchedTokens = findMatchingTokens(terms[t]);
					if (!matchedTokens.length) return [];

					// Collect all postings from matching tokens (numeric IDs)
					var allIds = [];
					for (var mt = 0; mt < matchedTokens.length; mt++) {
						var p = tokenMap[matchedTokens[mt]];
						if (p) {
							for (var pi = 0; pi < p.length; pi++) allIds.push(p[pi]);
						}
					}

					if (candidates === null) {
						candidates = Object.create(null);
						for (var i = 0; i < allIds.length; i++) candidates[allIds[i]] = 0;
					} else {
						var next = Object.create(null);
						for (var j = 0; j < allIds.length; j++) {
							if (candidates[allIds[j]] !== undefined) next[allIds[j]] = 0;
						}
						candidates = next;
					}
					for (var k = 0; k < allIds.length; k++) {
						if (candidates[allIds[k]] !== undefined) candidates[allIds[k]]++;
					}
				}

				var results = [];
				for (var idx2 in candidates) {
					var pagePath = pageIds[idx2];
					var title = pages.titles[idx2];
					var type = pages.types[idx2];
					var text = pages.texts[idx2];
					var fullText = textCache.get(pagePath) || text;
					if (!title) continue;
					var snippet = '';
					for (var s = 0; s < terms.length; s++) {
						var ti = fullText.toLowerCase().indexOf(terms[s]);
						if (ti >= 0) {
							var start = Math.max(0, ti - 50);
							var end = Math.min(fullText.length, ti + terms[s].length + 50);
							if (start > 0) snippet += '...';
							snippet += fullText.substring(start, end);
							if (end < fullText.length) snippet += '...';
							break;
						}
					}
					results.push({ id: pagePath, title: title, type: type, snippet: snippet, score: candidates[idx2], displayPath: formatPath(pagePath) });
				}

				results.sort(function(a, b) { return b.score - a.score || a.id.localeCompare(b.id); });
				return results.slice(0, 20);
			}

			function debounce(fn, delay) {
				var timer;
				return function() {
					clearTimeout(timer);
					timer = setTimeout(fn, delay);
				};
			}

			function formatPath(path) {
				// Convert path to a readable breadcrumb for search results
				var parts = path.replace(/\\/g, '/').split('/');
				if (parts.length <= 1) return '';
				// Remove the filename (last part) — show the parent directory context
				var dirParts = parts.slice(0, -1);
				var label = '';
				for (var i = 0; i < dirParts.length; i++) {
					var p = dirParts[i];
					if (p === 'annex' && i + 1 < dirParts.length) {
						label += dirParts[i + 1] + ' ';
						i++;
					} else if (p.startsWith('chapter-')) {
						label += p.replace('chapter-', 'Chapter ') + ' ';
					} else if (p.startsWith('ifc') && !p.startsWith('ifcshared')) {
						label += p.replace(/-/g, ' ') + ' ';
					}
				}
				return label.trim();
			}

			function highlightTerms(text, query) {
				var terms = query.toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(/\s+/).filter(Boolean);
				var escaped = escapeHtml(text);
				for (var t = 0; t < terms.length; t++) {
					var regex = new RegExp('(' + terms[t] + ')', 'gi');
					escaped = escaped.replace(regex, '<mark>$1</mark>');
				}
				return escaped;
			}

			function renderResults(results, query) {
				if (!results.length) {
					searchResults.innerHTML = '<div class="search-no-results">No results found</div>';
				} else {
					var html = '';
					for (var i = 0; i < results.length; i++) {
						var r = results[i];
						html += '<div class="search-result-item" data-href="' + r.id + '" data-query="' + escapeHtml(query) + '" data-type="' + r.type + '">';
						html += '<div class="search-result-title">';
						html += '<span class="search-result-type">' + r.type + '</span>';
						html += escapeHtml(r.title);
						html += '</div>';
						if (r.displayPath) {
							html += '<div class="search-result-path">' + escapeHtml(r.displayPath) + '</div>';
						}
						if (r.snippet) {
							html += '<div class="search-result-snippet">' + highlightTerms(r.snippet, query) + '</div>';
						}
						html += '</div>';
					}
					searchResults.innerHTML = html;

					var items = searchResults.querySelectorAll('.search-result-item');
					for (var j = 0; j < items.length; j++) {
						items[j].addEventListener('click', function() {
							var href = this.getAttribute('data-href');
							var query = this.getAttribute('data-query');
							var type = this.getAttribute('data-type');
							closeSearch();
							navigateTo(href, null);
							// For ANNEX results, scroll to the matching entity link after page loads
							if (type === 'annex' && query) {
								pollUntil(function () { return !!contentArea.querySelector('a[href]'); },
									function () { scrollAnnexToEntity(query); }, 10, 300);
							}
						});
					}
				}
				searchResultsPanel.style.display = 'block';
				setDefaultContentVisible(false);
			}

			/**
			 * For ANNEX listing pages, scroll to the <a> whose text matches a search term.
			 * Annex listing pages (annex-b) contain <li><a href="...">Entity Name</a></li>.
			 */
			function scrollAnnexToEntity(query) {
				var terms = query.toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(/\s+/).filter(Boolean);
				var links = contentArea.querySelectorAll('a[href]');
				var bestMatch = null;
				var bestScore = 0;
				for (var k = 0; k < links.length; k++) {
					var text = (links[k].textContent || '').trim();
					var textLower = text.toLowerCase();
					var score = 0;
					for (var t = 0; t < terms.length; t++) {
						if (textLower === terms[t]) { score += 10; }
						else if (textLower.indexOf(terms[t]) === 0) { score += 5; }
						else if (textLower.indexOf(terms[t]) !== -1) { score += 1; }
					}
					if (score > bestScore) { bestScore = score; bestMatch = links[k]; }
				}
				if (bestMatch) {
					bestMatch.scrollIntoView({ block: 'center', behavior: 'smooth' });
				}
			}

			function closeSearch() {
				searchInput.value = '';
				hideSearchPanel();
			}

			document.getElementById('search-close-btn').addEventListener('click', closeSearch);

			var doSearch = debounce(function() {
				var query = searchInput.value.trim();
				if (query.length < 2) {
					setTimeout(function() {
						if (searchInput.value.trim().length < 2) hideSearchPanel();
					}, 500);
					return;
				}
				if (!searchActive) {
					searchActive = true;
					setDefaultContentVisible(false);
				}
				var results = searchIndex(query);
				renderResults(results, query);
			}, 200);

			searchInput.addEventListener('input', doSearch);
			searchInput.addEventListener('keydown', function(e) {
				if (e.key === 'Escape') {
					closeSearch();
					searchInput.blur();
				}
			});

			// --- Startup ---
			// Deferred to the very end so every var above is initialized before the
			// first render (handleHashNavigation → renderPage → hideSearchPanel).
			// Top-bar links are static shell markup — rewrite once so they too open
			// the SPA (with sidebar) in a new tab/window.
			makeLinksShareable(tocGrid);
			handleHashNavigation();
		})();

