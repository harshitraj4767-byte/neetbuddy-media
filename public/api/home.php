<?php
declare(strict_types=1);

require_once __DIR__ . '/auth/lib.php';

nb_cors();

$pdo = nb_pdo();

function nb_home_count(PDO $pdo, string $sql): int
{
    try {
        return (int)$pdo->query($sql)->fetchColumn();
    } catch (Throwable $e) {
        return 0;
    }
}

// Stats for home page
$totalQuestions = nb_home_count($pdo, 'SELECT COUNT(*) FROM questions');
$totalUsers = nb_home_count($pdo, 'SELECT COUNT(*) FROM profiles');
$totalTests = nb_home_count($pdo, 'SELECT COUNT(*) FROM tests');

// Featured / Upcoming Contests
$contests = [];
try {
    $stmt = $pdo->query("SELECT id, title, description, duration_min, total_questions, prize_pool, starts_at, ends_at FROM tests WHERE type = 'contest' AND (ends_at IS NULL OR ends_at > NOW()) ORDER BY starts_at ASC LIMIT 4");
    $contests = $stmt->fetchAll(PDO::FETCH_ASSOC);
} catch (Throwable $e) {}

// Daily DPP
$daily = null;
try {
    $stmt = $pdo->query("SELECT id, title, total_questions, duration_min FROM tests WHERE type = 'dpp' OR type = 'daily' ORDER BY created_at DESC LIMIT 1");
    $daily = $stmt->fetch(PDO::FETCH_ASSOC) ?: null;
} catch (Throwable $e) {}

nb_json([
    'stats' => [
        'total_questions' => $totalQuestions,
        'total_users' => $totalUsers,
        'total_tests' => $totalTests,
    ],
    'featured_contests' => $contests,
    'daily_challenge' => $daily,
]);
