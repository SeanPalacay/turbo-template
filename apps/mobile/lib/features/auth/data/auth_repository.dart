import 'dart:developer' as developer;

import 'package:cookie_jar/cookie_jar.dart';
import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:mobile/core/constants/api_constants.dart';
import 'package:mobile/features/auth/data/models/session_model.dart';
import 'package:mobile/services/api/api_client.dart';
import 'package:mobile/services/storage/secure_storage_service.dart';
import 'package:riverpod_annotation/riverpod_annotation.dart';

part 'auth_repository.g.dart';

class AuthRepository {
  AuthRepository(this._dio, this._storage, this._cookieJar);

  final Dio _dio;
  final SecureStorageService _storage;
  final PersistCookieJar _cookieJar;

  // Release builds keep `log()`, and `adb logcat` shows it. Never pass a response body.
  void _logDebug(String message) {
    if (kDebugMode) {
      developer.log(message, name: 'AuthRepository');
    }
  }

  Map<String, dynamic>? _parseJsonBody(Response<dynamic> response) {
    final data = response.data;
    if (data is Map<String, dynamic>) return data;
    if (data is String && data.isNotEmpty) {
      // The body carries the session token, so only its size is logged.
      _logDebug('Auth response was an undecoded String (${data.length} chars)');
    }
    return null;
  }

  Future<SessionModel?> signIn({
    required String email,
    required String password,
  }) async {
    final response = await _dio.post<Object?>(
      ApiConstants.signIn,
      data: {'email': email, 'password': password},
    );

    _logDebug(
      'signIn status=${response.statusCode} '
      'type=${response.data.runtimeType}',
    );

    final body = _parseJsonBody(response);
    if (response.statusCode == 200 && body != null) {
      final session = SessionModel.fromAuthResponse(body);
      await _storage.setSessionToken(session.session.token);
      return session;
    }
    return null;
  }

  // Better Auth answers a sign-up that needs verification with no token. It answers the same for
  // an address that is taken.
  Future<SessionModel?> signUp({
    required String email,
    required String password,
    required String name,
  }) async {
    final response = await _dio.post<Object?>(
      ApiConstants.signUp,
      data: {'email': email, 'password': password, 'name': name},
    );

    _logDebug(
      'signUp status=${response.statusCode} '
      'type=${response.data.runtimeType}',
    );

    final body = _parseJsonBody(response);
    if (response.statusCode == 200 && body != null) {
      if (body['token'] == null && body['session'] == null) {
        throw const EmailVerificationRequired();
      }
      final session = SessionModel.fromAuthResponse(body);
      await _storage.setSessionToken(session.session.token);
      return session;
    }
    return null;
  }

  // In `finally`: a failed request must not leave the session on the device.
  Future<void> signOut() async {
    try {
      await _dio.post<Object?>(ApiConstants.signOut);
    } finally {
      await _cookieJar.deleteAll();
      await _storage.deleteSessionToken();
      await _storage.deleteCookie();
    }
  }

  // App Store Review Guideline 5.1.1(v) requires deletion inside the app.
  Future<void> deleteAccount({required String password}) async {
    try {
      await _dio.post<Object?>(
        ApiConstants.deleteAccount,
        data: {'password': password},
      );
    } on DioException catch (error) {
      throw DeleteAccountException(_classifyDeleteFailure(error));
    }

    await _cookieJar.deleteAll();
    await _storage.deleteSessionToken();
    await _storage.deleteCookie();
  }

  DeleteAccountFailure _classifyDeleteFailure(DioException error) {
    final response = error.response;

    if (response?.statusCode == 404) return DeleteAccountFailure.notEnabled;

    final body = response?.data;
    final code = body is Map<String, dynamic> ? body['code'] : null;

    switch (code) {
      case 'INVALID_PASSWORD':
        return DeleteAccountFailure.invalidPassword;
      // Google accounts have no password. Better Auth checks session freshness for them instead.
      case 'CREDENTIAL_ACCOUNT_NOT_FOUND':
        return DeleteAccountFailure.noPasswordSet;
      case 'SESSION_EXPIRED':
        return DeleteAccountFailure.reauthenticationRequired;
      case 'LAST_ADMIN':
        return DeleteAccountFailure.lastAdmin;
      default:
        return DeleteAccountFailure.unknown;
    }
  }

  Future<SessionModel?> getSession() async {
    try {
      final response = await _dio.get<Object?>(ApiConstants.getSession);

      _logDebug(
        'getSession status=${response.statusCode} '
        'type=${response.data.runtimeType}',
      );

      final body = _parseJsonBody(response);
      if (response.statusCode == 200 && body != null) {
        return SessionModel.fromAuthResponse(body);
      }
      return null;
    } on DioException {
      return null;
    }
  }
}

class EmailVerificationRequired implements Exception {
  const EmailVerificationRequired();
}

enum DeleteAccountFailure {
  invalidPassword,

  noPasswordSet,

  reauthenticationRequired,

  lastAdmin,

  notEnabled,

  unknown,
}

class DeleteAccountException implements Exception {
  const DeleteAccountException(this.failure);

  final DeleteAccountFailure failure;

  @override
  String toString() => 'DeleteAccountException(${failure.name})';
}

@Riverpod(keepAlive: true)
AuthRepository authRepository(Ref ref) {
  final dio = ref.watch(dioProvider);
  final storage = ref.watch(secureStorageProvider);
  final cookieJar = ref.watch(cookieJarProvider);
  return AuthRepository(dio, storage, cookieJar);
}
