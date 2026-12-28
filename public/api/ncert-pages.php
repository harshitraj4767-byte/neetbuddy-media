<?php
// NCERT Page Practice: page-wise NCERT Biology questions + per-user progress.
//
// Content: read from ncert_pp_* tables (sql/11_ncert_page_practice.sql). Until
// those tables are imported, the same content is served from the static JSON
// in /api/ncert-pages/ so the feature works on a fresh database too.
// Progress: ncert_pp_attempts / ncert_pp_bookmarks, created on first use.
//
//   GET  ?action=chapters
//   GET  ?action=chapter&id=c11-1
//   GET  ?action=progress[&chapter=c11-1]        (signed in)
//   POST ?action=answer   {question_id, chapter_id, selected, is_correct}
//   POST ?action=bookmark {question_id, chapter_id, on}
//   POST ?action=reset    {chapter_id}
declare(strict_types=1);

require_once __DIR__ . '/auth/lib.php';

nb_cors();

$action = (string) ($_GET['action'] ?? 'chapters');

function pp_json_dir(): string
{
    return __DIR__ . '/ncert-pages';
}

function pp_read_json(string $name): ?array
{
    if (!preg_match('/^[a-z0-9-]+$/', $name)) {
        return null;
    }
    $file = pp_json_dir() . '/' . $name . '.json';
    if (!is_file($file)) {
        return null;
    }
    $data = json_decode((string) file_get_contents($file), true);
    return is_array($data) ? $data : null;
}

/** True once the content tables exist and hold rows. */
function pp_db_has_content(?PDO $pdo): bool
{
    if (!$pdo) {
        return false;
    }
    try {
        $n = (int) $pdo->query('SELECT COUNT(*) FROM ncert_pp_chapters')->fetchColumn();
        return $n > 0;
    } catch (Throwable $e) {
        return false;
    }
}

function pp_ensure_progress_tables(PDO $pdo): void
{
    static $done = false;
    if ($done) {
        return;
    }
    $done = true;
    try {
        $pdo->exec('CREATE TABLE IF NOT EXISTS ncert_pp_attempts (
            user_id VARCHAR(64) NOT NULL,
            question_id VARCHAR(40) NOT NULL,
            chapter_id VARCHAR(16) NOT NULL,
            selected TINYINT NOT NULL,
            is_correct TINYINT(1) NOT NULL,
            updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            PRIMARY KEY (user_id, question_id),
            KEY idx_pp_att_chapter (user_id, chapter_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
        $pdo->exec('CREATE TABLE IF NOT EXISTS ncert_pp_bookmarks (
            user_id VARCHAR(64) NOT NULL,
            question_id VARCHAR(40) NOT NULL,
            chapter_id VARCHAR(16) NOT NULL,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (user_id, question_id),
            KEY idx_pp_bm_chapter (user_id, chapter_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
    } catch (Throwable $e) {
        error_log('[ncert-pages] ensure tables skipped: ' . $e->getMessage());
    }
}

function pp_user_id(): ?string
{
    try {
        return nb_current_user_id();
    } catch (Throwable $e) {
        return null;
    }
}

function pp_valid_chapter(string $id): bool
{
    return (bool) preg_match('/^ch?1[12]-\d{1,2}$/', $id);
}

$pdo = nb_db_try();

switch ($action) {
    case 'chapters': {
        if (pp_db_has_content($pdo)) {
            $rows = $pdo->query('SELECT id, class_no, chapter_no, ord, title, file, page_offset, pdf_url, page_count, question_count, pyq_count FROM ncert_pp_chapters ORDER BY ord ASC')->fetchAll();
            $out = array_map(static fn($r) => [
                'id' => $r['id'], 'cls' => (int) $r['class_no'], 'ch' => (int) $r['chapter_no'], 'ord' => (int) $r['ord'],
                'title' => $r['title'], 'file' => $r['file'], 'off' => (int) $r['page_offset'], 'pdf' => $r['pdf_url'],
                'pages' => (int) $r['page_count'], 'questions' => (int) $r['question_count'], 'pyqs' => (int) $r['pyq_count'],
            ], $rows);
            nb_json(['chapters' => $out, 'source' => 'db']);
        }
        $idx = pp_read_json('index');
        nb_json(['chapters' => $idx['chapters'] ?? [], 'source' => 'static']);
    }

    case 'chapter': {
        $id = (string) ($_GET['id'] ?? '');
        if (!pp_valid_chapter($id)) {
            nb_fail('Unknown chapter', 404);
        }
        // Chemistry ids (ch11-N, ch12-N) are static JSON only.
        if (strpos($id, 'ch') !== 0 && pp_db_has_content($pdo)) {
            $c = $pdo->prepare('SELECT * FROM ncert_pp_chapters WHERE id = ? LIMIT 1');
            $c->execute([$id]);
            $ch = $c->fetch();
            if ($ch) {
                $p = $pdo->prepare('SELECT page_no, title, summary FROM ncert_pp_pages WHERE chapter_id = ? ORDER BY ord ASC');
                $p->execute([$id]);
                $q = $pdo->prepare('SELECT id, page_no, kind, question, options, answer, explanation, pyq_label, image_file, source_box FROM ncert_pp_questions WHERE chapter_id = ? ORDER BY page_no ASC, ord ASC');
                $q->execute([$id]);
                $byPage = [];
                foreach ($q->fetchAll() as $r) {
                    $item = [
                        'id' => $r['id'], 'k' => $r['kind'], 'q' => $r['question'],
                        'o' => json_decode((string) $r['options'], true) ?: [],
                        'a' => (int) $r['answer'], 'e' => (string) ($r['explanation'] ?? ''),
                    ];
                    if (!empty($r['pyq_label'])) $item['pyq'] = $r['pyq_label'];
                    if (!empty($r['image_file'])) $item['img'] = $r['image_file'];
                    if (!empty($r['source_box'])) $item['src'] = json_decode((string) $r['source_box'], true);
                    $byPage[(int) $r['page_no']][] = $item;
                }
                $secs = [];
                foreach ($p->fetchAll() as $pg) {
                    $n = (int) $pg['page_no'];
                    $secs[] = ['pg' => $n, 'title' => $pg['title'], 'desc' => (string) ($pg['summary'] ?? ''), 'qs' => $byPage[$n] ?? []];
                }
                nb_json([
                    'id' => $ch['id'], 'cls' => (int) $ch['class_no'], 'ch' => (int) $ch['chapter_no'], 'ord' => (int) $ch['ord'],
                    'title' => $ch['title'], 'file' => $ch['file'], 'off' => (int) $ch['page_offset'], 'pdf' => $ch['pdf_url'],
                    'pages' => count($secs), 'questions' => (int) $ch['question_count'], 'pyqs' => (int) $ch['pyq_count'],
                    'secs' => $secs, 'source' => 'db',
                ]);
            }
        }
        $data = pp_read_json($id);
        if (!$data) {
            nb_fail('Chapter not found', 404);
        }
        $data['source'] = 'static';
        nb_json($data);
    }

    case 'progress': {
        $uid = pp_user_id();
        if (!$uid || !$pdo) {
            nb_json(['signed_in' => false, 'attempts' => [], 'bookmarks' => []]);
        }
        pp_ensure_progress_tables($pdo);
        $chapter = (string) ($_GET['chapter'] ?? '');
        try {
            if ($chapter !== '' && pp_valid_chapter($chapter)) {
                $a = $pdo->prepare('SELECT question_id, chapter_id, selected FROM ncert_pp_attempts WHERE user_id = ? AND chapter_id = ?');
                $a->execute([$uid, $chapter]);
                $b = $pdo->prepare('SELECT question_id FROM ncert_pp_bookmarks WHERE user_id = ? AND chapter_id = ?');
                $b->execute([$uid, $chapter]);
            } else {
                $a = $pdo->prepare('SELECT question_id, chapter_id, selected FROM ncert_pp_attempts WHERE user_id = ?');
                $a->execute([$uid]);
                $b = $pdo->prepare('SELECT question_id FROM ncert_pp_bookmarks WHERE user_id = ?');
                $b->execute([$uid]);
            }
            $attempts = [];
            foreach ($a->fetchAll() as $r) {
                $attempts[$r['question_id']] = (int) $r['selected'];
            }
            $bookmarks = array_map(static fn($r) => $r['question_id'], $b->fetchAll());
            nb_json(['signed_in' => true, 'attempts' => (object) $attempts, 'bookmarks' => $bookmarks]);
        } catch (Throwable $e) {
            nb_json(['signed_in' => true, 'attempts' => (object) [], 'bookmarks' => [], 'error' => 'progress_unavailable']);
        }
    }

    case 'answer':
    case 'bookmark':
    case 'reset': {
        if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'POST') {
            nb_fail('Method not allowed', 405);
        }
        $uid = pp_user_id();
        if (!$uid) {
            nb_fail('Authentication required', 401);
        }
        if (!$pdo) {
            nb_fail('Database unavailable', 503);
        }
        pp_ensure_progress_tables($pdo);
        $in = nb_body();
        $chapter = (string) ($in['chapter_id'] ?? '');
        if (!pp_valid_chapter($chapter)) {
            nb_fail('Invalid chapter_id', 400);
        }
        try {
            if ($action === 'reset') {
                $pdo->prepare('DELETE FROM ncert_pp_attempts WHERE user_id = ? AND chapter_id = ?')->execute([$uid, $chapter]);
                nb_json(['success' => true]);
            }
            $qid = (string) ($in['question_id'] ?? '');
            if (!preg_match('/^ch?1[12]-\d{1,2}:[a-z0-9]+:\d+$/', $qid)) {
                nb_fail('Invalid question_id', 400);
            }
            if ($action === 'answer') {
                $sel = (int) ($in['selected'] ?? -1);
                if ($sel < 0 || $sel > 3) {
                    nb_fail('Invalid selected', 400);
                }
                $ok = !empty($in['is_correct']) ? 1 : 0;
                $pdo->prepare('INSERT INTO ncert_pp_attempts (user_id, question_id, chapter_id, selected, is_correct)
                    VALUES (?, ?, ?, ?, ?)
                    ON DUPLICATE KEY UPDATE selected = VALUES(selected), is_correct = VALUES(is_correct)')
                    ->execute([$uid, $qid, $chapter, $sel, $ok]);
                nb_json(['success' => true]);
            }
            $on = !empty($in['on']);
            if ($on) {
                $pdo->prepare('INSERT IGNORE INTO ncert_pp_bookmarks (user_id, question_id, chapter_id) VALUES (?, ?, ?)')
                    ->execute([$uid, $qid, $chapter]);
            } else {
                $pdo->prepare('DELETE FROM ncert_pp_bookmarks WHERE user_id = ? AND question_id = ?')->execute([$uid, $qid]);
            }
            nb_json(['success' => true, 'bookmarked' => $on]);
        } catch (Throwable $e) {
            nb_fail('Could not save progress' . nb_detail($e), 500);
        }
    }

    default:
        nb_fail('Unknown action', 400);
}
