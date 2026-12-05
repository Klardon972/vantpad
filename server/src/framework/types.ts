export type FrameworkId = 'esx' | 'qbcore' | 'standalone';

export interface FrameworkJob {
    name: string;
    label: string;
    grades: { grade: number; name: string; label: string }[];
    /** Woher die Daten stammen, damit die Oberfläche das anzeigen kann. */
    source: 'database' | 'players' | 'fivem';
}

export interface Citizen {
    identifier: string;
    firstname: string;
    lastname: string;
    dateofbirth: string | null;
    sex: string | null;
    height: number | null;
    phone: string | null;
    job: string;
    jobGrade: number;
}

export interface Vehicle {
    plate: string;
    owner: string | null;
    model: string | null;
    type: string | null;
}

export interface DetectionResult {
    framework: FrameworkId;
    confidence: 'high' | 'medium' | 'low';
    evidence: string[];
}

export interface FrameworkAdapter {
    id: FrameworkId;
    listJobs(): Promise<FrameworkJob[]>;
    countCitizens(): Promise<number>;
    /** Alle Kennungen in stabiler Reihenfolge (für die Vergabe der Bürgernummern). */
    listIdentifiers(): Promise<string[]>;
    searchCitizens(q: string, limit: number): Promise<Citizen[]>;
    getCitizen(identifier: string): Promise<Citizen | null>;
    listMembers(job: string): Promise<Citizen[]>;
    searchVehicles(q: string, limit: number): Promise<Vehicle[]>;
    vehiclesOf(identifier: string): Promise<Vehicle[]>;
    licensesOf(identifier: string): Promise<{ type: string; label: string }[]>;
    /** Alle Charaktere eines FiveM-Accounts (license:xxxx). */
    charactersOf(license: string): Promise<Citizen[]>;
    /**
     * Job und Rang eines Charakters in der Datenbank setzen (nur für Spieler, die nicht online sind –
     * bei Online-Spielern ist der Zustand im Spiel maßgeblich, dort setzt die Resource den Job).
     */
    setJob(identifier: string, job: string, grade: number, labels: { job: string; grade: string }): Promise<boolean>;
}

/** "license:abc" -> "abc" */
export function licenseHash(license: string): string {
    return license.replace(/^license2?:/, '');
}
