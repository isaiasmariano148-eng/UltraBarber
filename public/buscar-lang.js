'use strict';
// Languages of the finder. Portuguese is the source; any text without a translation stays in Portuguese.
(() => {
  const WORDS = [
[
"Carregando…",
"Loading…",
"Cargando…",
"Chargement…"
],
[
"Meus dados",
"My details",
"Mis datos",
"Mes données"
],
[
"Ache uma barbearia perto de você e marque seu horário.",
"Find a barbershop near you and book your time.",
"Encuentra una barbería cerca de ti y reserva tu hora.",
"Trouvez un barbier près de chez vous et réservez."
],
[
"Entrar",
"Sign in",
"Entrar",
"Se connecter"
],
[
"Criar conta",
"Create account",
"Crear cuenta",
"Créer un compte"
],
[
"Continuar com Google",
"Continue with Google",
"Continuar con Google",
"Continuer avec Google"
],
[
"E-mail",
"Email",
"Correo",
"E-mail"
],
[
"Senha",
"Password",
"Contraseña",
"Mot de passe"
],
[
"Esqueci minha senha",
"I forgot my password",
"Olvidé mi contraseña",
"Mot de passe oublié"
],
[
"Seu nome",
"Your name",
"Tu nombre",
"Votre nom"
],
[
"Nome",
"Name",
"Nombre",
"Nom"
],
[
"WhatsApp com DDD",
"WhatsApp with area code",
"WhatsApp con código de área",
"WhatsApp avec indicatif"
],
[
"Crie uma senha (mínimo 6)",
"Create a password (6 or more)",
"Crea una contraseña (mínimo 6)",
"Créez un mot de passe (6 minimum)"
],
[
"Verifique seu e-mail",
"Check your email",
"Revisa tu correo",
"Vérifiez votre e-mail"
],
[
"Enviamos um código para",
"We sent a code to",
"Enviamos un código a",
"Nous avons envoyé un code à"
],
[
". Olhe também a pasta de Spam.",
". Check the spam folder too.",
". Mira también la carpeta de spam.",
". Regardez aussi les spams."
],
[
"Código",
"Code",
"Código",
"Code"
],
[
"Confirmar",
"Confirm",
"Confirmar",
"Confirmer"
],
[
"Não chegou? Reenviar código",
"Didn't arrive? Send again",
"¿No llegó? Reenviar código",
"Pas reçu ? Renvoyer le code"
],
[
"Voltar",
"Back",
"Volver",
"Retour"
],
[
"Criar senha nova",
"Create a new password",
"Crear contraseña nueva",
"Créer un nouveau mot de passe"
],
[
"E-mail da sua conta",
"Your account email",
"Correo de tu cuenta",
"E-mail de votre compte"
],
[
"Código que chegou no e-mail",
"Code from the email",
"Código que llegó al correo",
"Code reçu par e-mail"
],
[
"Senha nova (mínimo 6)",
"New password (6 or more)",
"Contraseña nueva (mínimo 6)",
"Nouveau mot de passe (6 minimum)"
],
[
"Enviar código",
"Send code",
"Enviar código",
"Envoyer le code"
],
[
"Salvar senha nova",
"Save new password",
"Guardar contraseña nueva",
"Enregistrer le mot de passe"
],
[
"Olá,",
"Hello,",
"Hola,",
"Bonjour,"
],
[
"Meus agendamentos",
"My bookings",
"Mis reservas",
"Mes rendez-vous"
],
[
"Nenhum horário marcado. Procure uma barbearia abaixo.",
"No bookings yet. Search for a barbershop below.",
"Sin reservas. Busca una barbería abajo.",
"Aucun rendez-vous. Cherchez un barbier ci-dessous."
],
[
"Lembrar no celular",
"Remind me on my phone",
"Recordar en el celular",
"Me le rappeler"
],
[
"Ver ou mudar",
"View or change",
"Ver o cambiar",
"Voir ou modifier"
],
[
"Como chegar",
"Directions",
"Cómo llegar",
"Itinéraire"
],
[
"Minhas favoritas",
"My favorites",
"Mis favoritas",
"Mes favoris"
],
[
"Já fui",
"Past visits",
"Ya fui",
"Déjà visités"
],
[
"Marcar de novo",
"Book again",
"Reservar de nuevo",
"Réserver à nouveau"
],
[
"Procurar barbearias",
"Search barbershops",
"Buscar barberías",
"Chercher un barbier"
],
[
"Procurar perto de mim",
"Search near me",
"Buscar cerca de mí",
"Chercher près de moi"
],
[
"Cidade ou bairro. Ex.: Juiz de Fora, MG",
"City or area",
"Ciudad o barrio",
"Ville ou quartier"
],
[
"Nome da barbearia",
"Barbershop name",
"Nombre de la barbería",
"Nom du barbier"
],
[
"Buscar",
"Search",
"Buscar",
"Chercher"
],
[
"Procurando…",
"Searching…",
"Buscando…",
"Recherche…"
],
[
"Marque direto aqui",
"Book right here",
"Reserva aquí mismo",
"Réservez ici"
],
[
"Faz parte do UltraBarber",
"On UltraBarber",
"Parte de UltraBarber",
"Sur UltraBarber"
],
[
"Marcar horário",
"Book a time",
"Reservar hora",
"Réserver"
],
[
"Ainda não há barbearia do UltraBarber nessa busca.",
"No UltraBarber shops in this search yet.",
"Aún no hay barberías UltraBarber en esta búsqueda.",
"Pas encore de barbier UltraBarber ici."
],
[
"Outras barbearias da região",
"Other barbershops nearby",
"Otras barberías de la zona",
"Autres barbiers à proximité"
],
[
"Atenção:",
"Careful:",
"Atención:",
"Attention :"
],
[
"estas barbearias não fazem parte do UltraBarber. Os dados vêm de um mapa público (OpenStreetMap) ou de outras pessoas e podem estar errados. Confirme o número, não pague antes, não clique em links que receber e prefira pagar no local. Conferir é responsabilidade sua.",
"these shops are not on UltraBarber. The data comes from a public map (OpenStreetMap) or other people and may be wrong. Confirm the number, do not pay in advance, do not tap links you receive and prefer to pay at the shop. Checking is up to you.",
"estas barberías no son parte de UltraBarber. Los datos vienen de un mapa público (OpenStreetMap) o de otras personas y pueden estar mal. Confirma el número, no pagues antes, no abras enlaces que recibas y prefiere pagar en el local. Verificar es tu responsabilidad.",
"ces salons ne font pas partie d'UltraBarber. Les données viennent d'une carte publique (OpenStreetMap) ou d'autres personnes et peuvent être fausses. Confirmez le numéro, ne payez pas d'avance, n'ouvrez pas les liens reçus et payez sur place. La vérification vous revient."
],
[
"Telefone não informado no mapa",
"No phone on the map",
"Sin teléfono en el mapa",
"Pas de téléphone sur la carte"
],
[
"Enviar mensagem via WhatsApp",
"Send a WhatsApp message",
"Enviar mensaje por WhatsApp",
"Envoyer un message WhatsApp"
],
[
"Pedir para a barbearia confirmar",
"Ask the shop to confirm",
"Pedir que la barbería confirme",
"Demander au salon de confirmer"
],
[
"Avisar que está errada",
"Report a problem",
"Avisar que está mal",
"Signaler une erreur"
],
[
"Obrigado pelo aviso.",
"Thanks for letting us know.",
"Gracias por avisar.",
"Merci pour le signalement."
],
[
"Confirmada pela barbearia",
"Confirmed by the shop",
"Confirmada por la barbería",
"Confirmé par le salon"
],
[
"Adicionada por cliente, ainda não confirmada",
"Added by a client, not confirmed yet",
"Agregada por un cliente, sin confirmar",
"Ajouté par un client, non confirmé"
],
[
"Use sua localização ou escreva sua cidade para ver outras barbearias.",
"Use your location or type your city to see other shops.",
"Usa tu ubicación o escribe tu ciudad para ver otras.",
"Utilisez votre position ou écrivez votre ville."
],
[
"O mapa público não mostrou outras por aqui.",
"The public map shows no others here.",
"El mapa público no mostró otras aquí.",
"La carte publique n'en montre pas d'autres ici."
],
[
"O mapa público não respondeu agora. Tente de novo em instantes.",
"The public map did not answer. Try again soon.",
"El mapa público no respondió. Intenta en un momento.",
"La carte ne répond pas. Réessayez bientôt."
],
[
"Ver mais no Google Maps",
"See more on Google Maps",
"Ver más en Google Maps",
"Voir plus sur Google Maps"
],
[
"Dados do mapa: © colaboradores do OpenStreetMap. Para buscar, enviamos só a sua região aproximada, sem o seu nome.",
"Map data: © OpenStreetMap contributors. To search, we send only your approximate area, without your name.",
"Datos del mapa: © colaboradores de OpenStreetMap. Solo enviamos tu zona aproximada, sin tu nombre.",
"Données : © contributeurs OpenStreetMap. Seule votre zone approximative est envoyée, sans votre nom."
],
[
"Não achou a sua barbearia?",
"Can't find your barbershop?",
"¿No encontraste tu barbería?",
"Votre barbier n'y est pas ?"
],
[
"Adicione nome, endereço, telefone e foto. Leva um minuto.",
"Add name, address, phone and photo. It takes a minute.",
"Agrega nombre, dirección, teléfono y foto. Toma un minuto.",
"Ajoutez nom, adresse, téléphone et photo. Une minute suffit."
],
[
"Adicionar barbearia",
"Add barbershop",
"Agregar barbería",
"Ajouter un barbier"
],
[
"Adicionar",
"Add",
"Agregar",
"Ajouter"
],
[
"Telefone ou WhatsApp com DDD",
"Phone or WhatsApp with area code",
"Teléfono o WhatsApp con código",
"Téléphone ou WhatsApp"
],
[
"Endereço: rua, número e cidade",
"Address: street, number and city",
"Dirección: calle, número y ciudad",
"Adresse : rue, numéro et ville"
],
[
"Estou aqui agora",
"I am here now",
"Estoy aquí ahora",
"Je suis sur place"
],
[
"Colocar foto",
"Add a photo",
"Poner foto",
"Ajouter une photo"
],
[
"Sou o responsável por esta barbearia",
"I run this barbershop",
"Soy responsable de esta barbería",
"Je gère ce salon"
],
[
"Coloque só dados públicos da barbearia e uma foto da fachada, sem rosto de pessoas. A foto aparece para os outros depois que a barbearia confirmar.",
"Use only public shop details and a photo of the front, with no faces. Others see the photo after the shop confirms.",
"Usa solo datos públicos y una foto de la fachada, sin rostros. Los demás ven la foto cuando la barbería confirme.",
"Uniquement des données publiques et une photo de la façade, sans visages. La photo est visible après confirmation du salon."
],
[
"Ponto marcado no mapa.",
"Spot marked on the map.",
"Punto marcado en el mapa.",
"Point placé sur la carte."
],
[
"Barbearia adicionada!",
"Barbershop added!",
"¡Barbería agregada!",
"Barbier ajouté !"
],
[
"Pedir confirmação no WhatsApp",
"Ask for confirmation on WhatsApp",
"Pedir confirmación por WhatsApp",
"Demander la confirmation sur WhatsApp"
],
[
"Confirmar barbearia",
"Confirm barbershop",
"Confirmar barbería",
"Confirmer le salon"
],
[
"Barbearia confirmada",
"Barbershop confirmed",
"Barbería confirmada",
"Salon confirmé"
],
[
"E-mail da barbearia",
"Shop email",
"Correo de la barbería",
"E-mail du salon"
],
[
"Ir para a busca",
"Go to search",
"Ir a la búsqueda",
"Aller à la recherche"
],
[
"Pronto! Agora os clientes veem o selo de confirmada.",
"Done! Clients now see the confirmed badge.",
"¡Listo! Ahora los clientes ven el sello de confirmada.",
"C'est fait ! Les clients voient le badge confirmé."
],
[
"Receber agendamentos: testar o UltraBarber grátis",
"Get bookings: try UltraBarber free",
"Recibir reservas: probar UltraBarber gratis",
"Recevoir des réservations : essayer UltraBarber"
],
[
"Escolher foto",
"Choose photo",
"Elegir foto",
"Choisir une photo"
],
[
"Salvar",
"Save",
"Guardar",
"Enregistrer"
],
[
"Sair da conta",
"Sign out",
"Salir de la cuenta",
"Se déconnecter"
],
[
"Apagar minha conta",
"Delete my account",
"Borrar mi cuenta",
"Supprimer mon compte"
],
[
"Apaga seus dados e favoritas. As barbearias guardam só o registro dos horários já marcados.",
"Deletes your data and favorites. Shops keep only the record of past bookings.",
"Borra tus datos y favoritas. Las barberías guardan solo el registro de las reservas.",
"Supprime vos données et favoris. Les salons gardent seulement l'historique des rendez-vous."
],
[
"Sua senha",
"Your password",
"Tu contraseña",
"Votre mot de passe"
],
[
"Apagar para sempre",
"Delete forever",
"Borrar para siempre",
"Supprimer définitivement"
],
[
"Privacidade",
"Privacy",
"Privacidad",
"Confidentialité"
],
[
"Termos",
"Terms",
"Términos",
"Conditions"
],
[
"Tentar de novo",
"Try again",
"Intentar de nuevo",
"Réessayer"
],
[
"Sem internet. Confira a conexão e tente de novo.",
"No internet. Check the connection and try again.",
"Sin internet. Revisa la conexión.",
"Pas d'internet. Vérifiez la connexion."
],
[
"Não conseguimos ver sua localização. Permita no celular ou escreva sua cidade.",
"We can't see your location. Allow it on the phone or type your city.",
"No vemos tu ubicación. Permítela o escribe tu ciudad.",
"Position introuvable. Autorisez-la ou écrivez votre ville."
],
[
"E-mail ou senha incorretos.",
"Wrong email or password.",
"Correo o contraseña incorrectos.",
"E-mail ou mot de passe incorrect."
],
[
"Código incorreto. Confira o e-mail mais recente.",
"Wrong code. Check the latest email.",
"Código incorrecto. Revisa el último correo.",
"Code incorrect. Regardez le dernier e-mail."
],
[
"O código venceu. Toque em Reenviar código.",
"The code expired. Tap Send again.",
"El código venció. Toca Reenviar.",
"Code expiré. Touchez Renvoyer."
],
[
"Este e-mail já tem cadastro. Faça login ou recupere sua senha.",
"This email already has an account. Sign in or recover your password.",
"Este correo ya tiene cuenta. Entra o recupera tu contraseña.",
"Cet e-mail a déjà un compte. Connectez-vous."
],
[
"Não conseguimos enviar o código agora. Tente de novo em alguns minutos.",
"We couldn't send the code now. Try again in a few minutes.",
"No pudimos enviar el código. Intenta en unos minutos.",
"Envoi impossible pour l'instant. Réessayez bientôt."
],
[
"Senha incorreta.",
"Wrong password.",
"Contraseña incorrecta.",
"Mot de passe incorrect."
],
[
"Não achamos esse lugar. Escreva a cidade e o estado.",
"We couldn't find this place. Type city and state.",
"No encontramos ese lugar. Escribe ciudad y estado.",
"Lieu introuvable. Écrivez la ville et la région."
]
];
  const SHAPES = [
[
"^Amanhã você tem horário na (.+) às (\\S+)\\.$",
"Tomorrow you have a booking at $1 at $2.",
"Mañana tienes hora en $1 a las $2.",
"Demain, rendez-vous chez $1 à $2."
],
[
"^É hoje! Você tem horário na (.+) às (\\S+)\\.$",
"It is today! Your booking at $1 is at $2.",
"¡Es hoy! Tienes hora en $1 a las $2.",
"C’est aujourd’hui ! Rendez-vous chez $1 à $2."
],
[
"^Faltam (\\d+) minutos para o seu horário na (.+), às (\\S+)\\. Hora de ir!$",
"$1 minutes to your booking at $2, at $3. Time to go!",
"Faltan $1 minutos para tu hora en $2, a las $3. ¡Hora de ir!",
"Plus que $1 minutes avant $2, à $3. En route !"
],
[
"^Falta menos de 1 hora para o seu horário na (.+), às (\\S+)\\.$",
"Less than 1 hour to your booking at $1, at $2.",
"Falta menos de 1 hora para $1, a las $2.",
"Moins d’une heure avant $1, à $2."
],
[
"^Seu horário na (.+) era às (\\S+)\\. Se atrasou, avise a barbearia\\.$",
"Your booking at $1 was at $2. If you are late, tell the shop.",
"Tu hora en $1 era a las $2. Si te atrasaste, avisa.",
"Votre rendez-vous chez $1 était à $2. En retard ? Prévenez le salon."
],
[
"^Telefone: (.+) \\(confirme antes\\)$",
"Phone: $1 (confirm first)",
"Teléfono: $1 (confirma antes)",
"Téléphone : $1 (à confirmer)"
],
[
"^(.*), às (\\d\\d:\\d\\d.*)$",
"$1, at $2",
"$1, a las $2",
"$1, à $2"
],
[
"^Já enviamos\\. Aguarde (\\d+) segundos.*$",
"Already sent. Wait $1 seconds to ask again.",
"Ya enviamos. Espera $1 segundos.",
"Déjà envoyé. Attendez $1 secondes."
],
[
"^Ela já aparece na busca.*$",
"It now appears in the search as \"not confirmed yet\".",
"Ya aparece en la búsqueda como \"sin confirmar\".",
"Il apparaît dans la recherche comme « non confirmé »."
]
];
  const AT = { en: 1, es: 2, fr: 3 };
  const LOCALE = { pt: 'pt-BR', en: 'en-US', es: 'es', fr: 'fr-FR' };
  const COUNTRY = { BR: 'pt', PT: 'pt', AO: 'pt', MZ: 'pt', CV: 'pt', FR: 'fr', BE: 'fr', LU: 'fr', SN: 'fr', CI: 'fr', ES: 'es', MX: 'es', AR: 'es', CL: 'es', CO: 'es', PE: 'es', UY: 'es', PY: 'es', BO: 'es', EC: 'es', VE: 'es', CR: 'es', PA: 'es', GT: 'es', HN: 'es', NI: 'es', SV: 'es', DO: 'es', CU: 'es' };
  const dict = new Map(WORDS.map((w) => [w[0], w]));
  const shapes = SHAPES.map((s) => [new RegExp(s[0]), s]);
  const chosen = localStorage.getItem('ub_busca_lang');
  const saved = chosen || localStorage.getItem('ub_busca_geo');
  const device = (navigator.language || 'pt').slice(0, 2).toLowerCase();
  const me = window.UBLang = { lang: LOCALE[saved] ? saved : (LOCALE[device] ? device : 'en'), get locale() { return LOCALE[this.lang]; }, t: (text) => say(text) };
  function say(text) {
    const at = AT[me.lang]; const clean = String(text).replace(/\s+/g, ' ').trim();
    if (!at || !clean) return text;
    const hit = dict.get(clean);
    let out = hit && hit[at];
    if (!out) for (const [re, s] of shapes) if (re.test(clean)) { out = clean.replace(re, s[at]); break; }
    return out ? String(text).replace(/^(\s*)[\s\S]*?(\s*)$/, (_, a, b) => a + out + b) : text;
  }
  function walk(node) {
    if (node.nodeType === 3) { if (!node.parentElement?.closest('[data-raw],script,style')) { const v = say(node.data); if (v !== node.data) node.data = v; } return; }
    if (node.nodeType !== 1 || node.matches('[data-raw],script,style')) return;
    for (const a of ['placeholder', 'aria-label']) if (node.hasAttribute(a)) { const v = say(node.getAttribute(a)); if (v !== node.getAttribute(a)) node.setAttribute(a, v); }
    node.childNodes.forEach(walk);
  }
  const pick = document.getElementById('lang');
  function use(lang) { me.lang = lang; document.documentElement.lang = LOCALE[lang]; pick.value = lang; walk(document.body); }
  pick.onchange = () => { localStorage.setItem('ub_busca_lang', pick.value); location.reload(); };
  new MutationObserver((list) => { if (AT[me.lang]) list.forEach((m) => { if (m.type === 'characterData') walk(m.target); else m.addedNodes.forEach(walk); }); }).observe(document.body, { childList: true, subtree: true, characterData: true });
  use(me.lang);
  // Without a choice made by the person, the country where the phone is decides (not when it looks like a VPN).
  if (!chosen) fetch('/api/geo/billing-status', { headers: { 'x-client-tz': Intl.DateTimeFormat().resolvedOptions().timeZone || '' } }).then((r) => r.json()).then((g) => {
    const lang = COUNTRY[g.country] || 'en';
    if (!g.country || g.vpn_suspected || lang === me.lang) return;
    localStorage.setItem('ub_busca_geo', lang);
    if (me.lang === 'pt') use(lang); else location.reload();
  }).catch(() => {});
})();
