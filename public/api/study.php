<?php
declare(strict_types=1);

require_once __DIR__ . '/auth/lib.php';

nb_cors();

$pdo = nb_pdo();
$subjectId = $_GET['subject_id'] ?? null;
$chapterId = $_GET['chapter_id'] ?? null;

$sql = 'SELECT * FROM study_materials WHERE 1=1';
$params = [];
if ($subjectId) {
    $sql .= ' AND subject_id = :sid';
    $params[':sid'] = $subjectId;
}
if ($chapterId) {
    $sql .= ' AND chapter_id = :cid';
    $params[':cid'] = $chapterId;
}
$sql .= ' ORDER BY order_index ASC LIMIT 100';

try {
    $stmt = $pdo->prepare($sql);
    $stmt->execute($params);
    nb_json(['materials' => $stmt->fetchAll(PDO::FETCH_ASSOC)]);
} catch (Throwable $e) {
    error_log('[study] ' . $e->getMessage());
    nb_json(['materials' => []]);
}
