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
    searchCitizens(q: string, limit: number): Promise<Citizen[]>;
    getCitizen(identifier: string): Promise<Citizen | null>;
    listMembers(job: string): Promise<Citizen[]>;
    searchVehicles(q: string, limit: number): Promise<Vehicle[]>;
    vehiclesOf(identifier: string): Promise<Vehicle[]>;
    licensesOf(identifier: string): Promise<{ type: string; label: string }[]>;
    /** Alle Charaktere eines FiveM-Accounts (license:xxxx). */
    charactersOf(license: string): Promise<Citizen[]>;
}

/** "license:abc" -> "abc" */
export function licenseHash(license: string): string {
    return license.replace(/^license2?:/, '');
}
