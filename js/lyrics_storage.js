import { ensureSongIds, saveSong, TOMBSTONES_KEY, DEFAULT_SONGS_URL } from './song_store.js';

// Set once the default songs have been offered to this browser. After that
// they are never loaded again, so a user who deletes songs (even all of them)
// is never reset to the defaults and their data is never overwritten.
const DEFAULTS_SEEDED_KEY = 'defaults-seeded';

// True if localStorage holds at least one real song (an object with lyrics).
function hasAnySongs() {
    for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key || key === DEFAULTS_SEEDED_KEY) continue;
        try {
            const data = JSON.parse(localStorage.getItem(key));
            if (data && typeof data.lyrics === 'string') return true;
        } catch (e) {
            // Not JSON (a plain setting) - not a song
        }
    }
    return false;
}

// Seeds the default songs on a true first visit only. Never removes anything.
// Callers that arrive while a run is in progress share it, so two callers
// can't both seed.
let defaultsRun = null;
function loadDefaultSongs() {
    if (!defaultsRun) {
        defaultsRun = seedDefaultSongs().finally(() => { defaultsRun = null; });
    }
    return defaultsRun;
}

async function seedDefaultSongs() {
    try {
        // Clean up any old font size entries from previous versions
        for (let i = localStorage.length - 1; i >= 0; i--) {
            const key = localStorage.key(i);
            if (key && (key.startsWith('lyrics-font-size-') || key === 'lyrics-font-size' || key.startsWith('lyrics-auto-fit-'))) {
                localStorage.removeItem(key);
            }
        }

        // Give songs from before ids existed their permanent id
        ensureSongIds();

        if (localStorage.getItem(DEFAULTS_SEEDED_KEY)) return;

        // Existing user from before this flag existed: keep their songs as-is
        if (hasAnySongs()) {
            localStorage.setItem(DEFAULTS_SEEDED_KEY, '1');
            return;
        }

        const response = await fetch(DEFAULT_SONGS_URL);
        if (!response.ok) {
            throw new Error(`HTTP error! status: ${response.status}`);
        }
        const songs = JSON.parse(await response.text());

        Object.entries(songs).forEach(([song, data]) => {
            // Skip malformed/non-song entries (e.g. stale layout-cache data)
            if (!data || typeof data.lyrics !== 'string') {
                return;
            }
            if (!data.set) {
                data.set = 1;
            }
            // Defaults are not the user's own changes, so no updatedAt
            saveSong(song, data, { touch: false });
        });

        ensureSongIds();
        localStorage.setItem(DEFAULTS_SEEDED_KEY, '1');
        window.updateSongDropdown(window.currentSetNumber);
    } catch (error) {
        // Error loading default songs; will retry on next load
    }
}



window.currentSetNumber = 1;

function getSetNames() {
    try { return JSON.parse(localStorage.getItem('set-names')) || {}; }
    catch(e) { return {}; }
}

function getSetName(setNumber) {
    const names = getSetNames();
    return names[setNumber] || `Set ${setNumber}`;
}

window.refreshSetDropdownItems = function() {
    for (let i = 1; i <= 10; i++) {
        const item = document.querySelector(`#setDropdown [data-set="${i}"]`);
        if (item) item.textContent = getSetName(i);
    }
};

window.renameCurrentSet = function() {
    const n = window.currentSetNumber;
    const current = getSetName(n);
    const newName = prompt(`Rename "${current}":`, current);
    if (newName !== null && newName.trim()) {
        const names = getSetNames();
        names[n] = newName.trim();
        localStorage.setItem('set-names', JSON.stringify(names));
        const btn = document.getElementById('setDropdownButton');
        if (btn) btn.textContent = newName.trim();
        window.refreshSetDropdownItems();
    }
};

window.updateSongDropdown = function(setNumber = 1, skipAutoDisplay = false) {
    window.currentSetNumber = setNumber;
    const dropdown = document.getElementById('songDropdown');
    if (dropdown) {
        dropdown.innerHTML = ''; // Clear existing items

        // Collect all songs for the specified set, in display order
        const songs = typeof window.getSongsInSet === 'function'
            ? window.getSongsInSet(setNumber)
            : [];

        // Update the set dropdown button text
        const setDropdownButton = document.getElementById('setDropdownButton');
        if (setDropdownButton) {
            setDropdownButton.textContent = getSetName(setNumber);
        }
        
        // Add songs to dropdown
        songs.forEach(song => {
            const li = document.createElement('li');
            const a = document.createElement('a');
            a.className = 'dropdown-item';
            a.href = '#';
            a.textContent = `${song.title}${song.artist ? ` - ${song.artist}` : ''}`;
            
            // Add click event listener
            a.addEventListener('click', function(e) {
                e.preventDefault();
                // Use autoFitLyrics if available, otherwise fallback to displayLyrics
                if (typeof autoFitLyrics === 'function') {
                    autoFitLyrics(song.title, song.artist, song.lyrics);
                } else if (typeof displayLyrics === 'function') {
                    displayLyrics(song.title, song.artist, song.lyrics);
                }
            });
            
            li.appendChild(a);
            dropdown.appendChild(li);
        });

        // If there are songs in this set, display the first one, unless a last viewed song exists
        if (songs.length > 0) {
            const lastViewedSong = localStorage.getItem('lastViewedSong');
            let songToDisplay = songs[0]; // Default to the first song

            if (lastViewedSong && lastViewedSong !== "") {
                const found = songs.find(s => s.title === lastViewedSong);
                if (found) {
                    songToDisplay = found;
                }
            }

            // Use autoFitLyrics if available, otherwise fallback to displayLyrics
            if (!skipAutoDisplay) {
                if (typeof autoFitLyrics === 'function') {
                    autoFitLyrics(songToDisplay.title, songToDisplay.artist, songToDisplay.lyrics);
                } else if (typeof displayLyrics === 'function') {
                    displayLyrics(songToDisplay.title, songToDisplay.artist, songToDisplay.lyrics);
                }
            }
        } else {
            if (typeof displayLyrics === 'function') {
                displayLyrics('Select a Song', '', '');
            }
        }
    } else {
        // Dropdown element not found
    }
};

// In the exportSongData function, modify the localStorage check
function exportSongData() {
    try {
        localStorage.removeItem('lastViewedSong');
        const exportData = {};
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (key !== DEFAULTS_SEEDED_KEY && key !== TOMBSTONES_KEY && !key.startsWith('sync-') && !key.startsWith('lyrics-font-size-') && !key.startsWith('metronome-bpm-')) {
                try {
                    exportData[key] = JSON.parse(localStorage.getItem(key));
                } catch (e) {
                    exportData[key] = localStorage.getItem(key);
                }
            }
        }


        const dataStr = JSON.stringify(exportData, null, 2);
        const dataBlob = new Blob([dataStr], { type: 'application/octet-stream' });
        const url = URL.createObjectURL(dataBlob);
        const link = document.createElement('a');
        link.href = url;
        const now = new Date();
        const dateString = now.toISOString().slice(0, 10);
        link.download = `lyrics_data_${dateString}.lyriset`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    } catch (error) {
        alert("Error during export. Please check the console for details.");
    }
}

function importSongData(file) {
    return new Promise((resolve, reject) => {
        if (!file.name.endsWith('.lyriset')) {
            reject(new Error('Invalid file extension. Only .lyriset files are supported.'));
            return;
        }

        const reader = new FileReader();

        reader.onload = function(e) {
            try {
                const importData = JSON.parse(e.target.result);

                Object.entries(importData).forEach(([key, value]) => {
                    // Device-local flag, never imported
                    if (key === DEFAULTS_SEEDED_KEY || key === TOMBSTONES_KEY || key.startsWith('sync-')) {
                        return;
                    }
                    // Skip font size entries since we use auto-fit now
                    if (key.startsWith('lyrics-font-size-')) {
                        return;
                    }
                    // Skip metronome-bpm entries since metronome is removed
                    if (key.startsWith('metronome-bpm-')) {
                        return;
                    }
                    // Skip stale layout-cache entries from old exports (not real songs)
                    if (key.startsWith('lyrics-layout-')) {
                        return;
                    }
                    if (value && typeof value.lyrics === 'string') {
                        // Keep a timestamp from the file; stamp songs that have none
                        saveSong(key, value, { touch: !value.updatedAt });
                    } else {
                        localStorage.setItem(key, JSON.stringify(value));
                    }
                });

                ensureSongIds();
                window.updateSongDropdown(window.currentSetNumber);
                resolve(Object.keys(importData).length);
            } catch (e) {
                reject(new Error('Invalid file format'));
            }
        };
        reader.onerror = function() {
            reject(new Error('Error reading file'));
        };

        reader.readAsText(file);
    });
}

function handleImportFile(event) {
    const file = event.target.files[0];
    if (!file) return;

    importSongData(file)
        .then(count => {
            alert(`Successfully imported ${count} songs`);
            location.reload();
        })
        .catch(error => {
            alert(`Import failed: ${error.message}`);
        });
}

// Expose functions relied on by inline HTML handlers (onclick/onchange) and
// other classic scripts. Needed because this file is a module (its top-level
// declarations are module-scoped, not global) — see js/reorder_songs.js for
// why (window.getSongsInSet must be attached before this file needs it).
window.loadDefaultSongs = loadDefaultSongs;
window.getSetNames = getSetNames;
window.getSetName = getSetName;
window.exportSongData = exportSongData;
window.importSongData = importSongData;
window.handleImportFile = handleImportFile;

if (typeof window.displayLyrics === 'undefined') {
    window.displayLyrics = function(song, artist, lyrics) {
        const lyricsContainer = document.getElementById('lyricsDisplay');
        if (!lyricsContainer) {
            return;
        }
        
        const titleElement = document.getElementById('songTitle');
        if (titleElement) {
            titleElement.textContent = song || 'Select a Song';
        }

        const artistElement = document.getElementById('songArtist');
        if (artistElement) {
            artistElement.textContent = artist || '';
        }

        lyricsContainer.innerHTML = '';

        const lyricsLines = (lyrics || '').split('\n');
        lyricsLines.forEach(line => {
            const lineDiv = document.createElement('div');
            lineDiv.textContent = line || '\u00A0';
            lyricsContainer.appendChild(lineDiv);
        });
        
        const currentStoredSong = lyricsContainer.getAttribute('data-song-title');
        if (!lyricsContainer.hasAttribute('data-original-lyrics') || currentStoredSong !== song) {
            lyricsContainer.setAttribute('data-original-lyrics', lyrics || '');
            lyricsContainer.setAttribute('data-song-title', song || '');
            lyricsContainer.setAttribute('data-lyrics-mode', 'original');
        }
    };
}
