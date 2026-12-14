import { createApp } from 'vue';
import { watchUploads } from './lib/uploads';
import { startLive } from './lib/live';
import { createRouter, createWebHashHistory, createWebHistory } from 'vue-router';
import App from './App.vue';
import { NUI, auth, get } from './lib/api';
import { applyPrefs, loadMe, session } from './lib/session';
import './styles/base.css';

const router = createRouter({
    // Im FiveM-Notbetrieb gibt es keinen Server für tiefe Links, daher Hash-Routing
    history: NUI ? createWebHashHistory() : createWebHistory(),
    routes: [
        { path: '/setup', component: () => import('./pages/Setup.vue'), meta: { bare: true } },
        { path: '/login', component: () => import('./pages/Login.vue'), meta: { bare: true } },
        { path: '/ingame', component: () => import('./pages/Ingame.vue'), meta: { bare: true } },
        { path: '/characters', component: () => import('./pages/Characters.vue'), meta: { bare: true, auth: true } },
        { path: '/', component: () => import('./pages/Dashboard.vue') },
        { path: '/citizens', component: () => import('./pages/Citizens.vue') },
        {
            // Bürgerakte mit Unterseiten (Reiter unter dem Ausweis)
            path: '/citizens/:id',
            component: () => import('./pages/CitizenProfile.vue'),
            children: [
                { path: '', component: () => import('./pages/citizen/CitizenOverview.vue') },
                { path: 'vehicles', component: () => import('./pages/citizen/CitizenVehicles.vue') },
                { path: 'documents', component: () => import('./pages/citizen/CitizenDocuments.vue') },
                { path: 'record', component: () => import('./pages/citizen/CitizenFile.vue') },
                { path: 'history', component: () => import('./pages/citizen/CitizenHistory.vue') },
            ],
        },
        { path: '/vehicles', component: () => import('./pages/Vehicles.vue') },
        { path: '/vehicles/:plate', component: () => import('./pages/VehicleDetail.vue') },
        { path: '/wanted', component: () => import('./pages/Wanted.vue') },
        { path: '/citizens/labels', component: () => import('./pages/CitizenLabels.vue') },
        { path: '/documents', component: () => import('./pages/Documents.vue') },
        { path: '/documents/templates', component: () => import('./pages/DocumentTemplates.vue') },
        { path: '/documents/stats', component: () => import('./pages/DocumentStats.vue') },
        { path: '/documents/:id(\\d+)', component: () => import('./pages/DocumentView.vue') },
        { path: '/documents/:id(\\d+)/edit', component: () => import('./pages/DocumentEdit.vue') },
        { path: '/timeclock', component: () => import('./pages/Timeclock.vue') },
        { path: '/dispatch', component: () => import('./pages/Dispatch.vue') },
        { path: '/livemap', component: () => import('./pages/Livemap.vue') },
        { path: '/calendar', component: () => import('./pages/Calendar.vue') },
        { path: '/mail', component: () => import('./pages/Mail.vue') },
        { path: '/laws', component: () => import('./pages/Laws.vue') },
        { path: '/laws/calculator', component: () => import('./pages/PenaltyCalculator.vue') },
        { path: '/laws/:slug', component: () => import('./pages/Laws.vue') },
        { path: '/patients', component: () => import('./pages/Patients.vue') },
        { path: '/patients/:identifier', component: () => import('./pages/PatientRecord.vue') },
        { path: '/orders', component: () => import('./pages/Orders.vue') },
        { path: '/wiki', component: () => import('./pages/Wiki.vue') },
        { path: '/wiki/new', component: () => import('./pages/WikiEdit.vue') },
        { path: '/wiki/:id(\\d+)', component: () => import('./pages/Wiki.vue') },
        { path: '/wiki/:id(\\d+)/edit', component: () => import('./pages/WikiEdit.vue') },
        { path: '/qualifications', component: () => import('./pages/Qualifications.vue') },
        { path: '/qualifications/new', component: () => import('./pages/QualificationEdit.vue') },
        { path: '/qualifications/:id(\\d+)', component: () => import('./pages/QualificationDetail.vue') },
        { path: '/qualifications/:id(\\d+)/edit', component: () => import('./pages/QualificationEdit.vue') },
        { path: '/qualifications/:id(\\d+)/exam', component: () => import('./pages/QualificationExam.vue') },
        { path: '/qualifications/:id(\\d+)/attempts/:aid(\\d+)', component: () => import('./pages/QualificationExam.vue') },
        { path: '/staff', component: () => import('./pages/Staff.vue') },
        { path: '/staff/:identifier', component: () => import('./pages/StaffProfile.vue') },
        { path: '/factions', component: () => import('./pages/Factions.vue') },
        { path: '/factions/:id', component: () => import('./pages/FactionDetail.vue') },
        { path: '/automation', component: () => import('./pages/Automation.vue') },
        { path: '/assistant', component: () => import('./pages/Assistant.vue') },
        { path: '/settings', component: () => import('./pages/Settings.vue') },
        { path: '/:rest(.*)', redirect: '/' },
    ],
});

let setupChecked = false;
router.beforeEach(async (to) => {
    if (!setupChecked) {
        setupChecked = true;
        const h = await get('/api/health').catch(() => null);
        if (h && !h.setupComplete && to.path !== '/setup') return '/setup';
    }
    if (to.meta.bare && !to.meta.auth) return true;
    if (!session.loaded) await loadMe();
    if (!session.me) return { path: '/login', query: { next: to.fullPath } };
    // Web-Anmeldung mit mehreren Charakteren und noch keinem gewählt → erst auswählen
    if (to.path !== '/characters' && !session.me.citizen && !session.me.account.ingame && session.me.characters.length > 1 && !session.me.account.superuser) {
        return { path: '/characters', query: { next: to.fullPath } };
    }
    return true;
});

window.addEventListener('vantpad:logout', () => {
    session.me = null;
    // Im Tablet nie die Browser-Anmeldung zeigen, sondern neu über das Spiel anmelden (Passwortabfrage)
    if (window.parent !== window) window.parent.postMessage({ type: 'vantpad:relogin' }, '*');
    else router.push('/login');
});

applyPrefs(session.prefs);
void auth;
createApp(App).use(router).mount('#app');
watchUploads();
startLive();
