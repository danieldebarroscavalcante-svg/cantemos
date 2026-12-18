from fastapi import (
    APIRouter,
    BackgroundTasks,
    Cookie,
    Depends,
    HTTPException,
    Request,
    Response,
    status,
)
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.deps import get_current_user
from app.core.ratelimit import RateLimiter, client_ip
from app.core.security import (
    create_access_token,
    hash_password,
    invite_matches,
    read_reset_token,
    verify_password,
)
from app.db.session import get_db
from app.modules.auth import service
from app.modules.auth.models import User
from app.modules.auth.schemas import (
    ForgotPasswordIn,
    LoginRequest,
    MembershipOut,
    PasswordIn,
    ProfileIn,
    ResetInfo,
    ResetPasswordIn,
    TokenResponse,
    UserOut,
)

router = APIRouter(prefix="/auth", tags=["auth"])

REFRESH_COOKIE = "eventmer_refresh"
REFRESH_COOKIE_PATH = "/api/v1/auth"


def _set_refresh_cookie(response: Response, token: str) -> None:
    settings = get_settings()
    response.set_cookie(
        REFRESH_COOKIE,
        token,
        max_age=settings.refresh_token_days * 24 * 3600,
        httponly=True,
        secure=settings.is_production,
        samesite="lax",
        path=REFRESH_COOKIE_PATH,
    )


def _token_response(user: User) -> TokenResponse:
    return TokenResponse(
        access_token=create_access_token(user.id),
        expires_in=get_settings().access_token_minutes * 60,
    )


@router.post("/login", response_model=TokenResponse)
def login(payload: LoginRequest, response: Response, db: Session = Depends(get_db)):
    user = service.authenticate(db, payload.email, payload.password)
    if user is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "E-mail ou senha incorretos.")
    _set_refresh_cookie(response, service.issue_refresh_token(db, user))
    return _token_response(user)


@router.post("/refresh", response_model=TokenResponse)
def refresh(
    response: Response,
    db: Session = Depends(get_db),
    refresh_token: str | None = Cookie(default=None, alias=REFRESH_COOKIE),
):
    rotated = service.rotate_refresh_token(db, refresh_token) if refresh_token else None
    if rotated is None:
        response.delete_cookie(REFRESH_COOKIE, path=REFRESH_COOKIE_PATH)
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Sessão expirada. Entre novamente.")
    user, new_token = rotated
    _set_refresh_cookie(response, new_token)
    return _token_response(user)


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
def logout(
    response: Response,
    db: Session = Depends(get_db),
    refresh_token: str | None = Cookie(default=None, alias=REFRESH_COOKIE),
):
    if refresh_token:
        service.revoke_refresh_token(db, refresh_token)
    response.delete_cookie(REFRESH_COOKIE, path=REFRESH_COOKIE_PATH)


password_limiter = RateLimiter(max_calls=10, per_seconds=600)


def _user_out(db: Session, user: User) -> UserOut:
    return UserOut(
        id=user.public_id,
        name=user.name,
        email=user.email,
        memberships=[
            MembershipOut(
                organization_id=org.public_id, organization_name=org.name, role=member.role
            )
            for org, member in service.memberships_of(db, user)
        ],
    )


@router.get("/me", response_model=UserOut)
def me(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return _user_out(db, user)


@router.put("/me", response_model=UserOut)
def update_profile(
    payload: ProfileIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)
):
    user.name = " ".join(payload.name.split())
    db.commit()
    return _user_out(db, user)


@router.post("/password", status_code=status.HTTP_204_NO_CONTENT)
def change_password(
    payload: PasswordIn,
    response: Response,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Troca a senha e encerra as sessões dos outros aparelhos (este continua logado)."""
    password_limiter.hit(f"user:{user.id}")
    if not verify_password(payload.current_password, user.password_hash):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Senha atual incorreta.")
    if payload.new_password == payload.current_password:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY, "A nova senha precisa ser diferente da atual."
        )
    user.password_hash = hash_password(payload.new_password)
    db.commit()
    service.revoke_all_refresh_tokens(db, user)
    _set_refresh_cookie(response, service.issue_refresh_token(db, user))


# ---------------------------------------------------------------- esqueci minha senha

forgot_ip_limiter = RateLimiter(max_calls=8, per_seconds=900)
forgot_email_limiter = RateLimiter(max_calls=3, per_seconds=900)
reset_limiter = RateLimiter(max_calls=20, per_seconds=600)


@router.post("/forgot-password", status_code=status.HTTP_202_ACCEPTED)
def forgot_password(
    payload: ForgotPasswordIn,
    request: Request,
    tasks: BackgroundTasks,
    db: Session = Depends(get_db),
):
    """Envia o link para criar uma nova senha. A resposta é sempre a mesma, para não revelar
    quem tem conta, e o e-mail sai em segundo plano para o tempo de resposta também não revelar."""
    email = service.normalize_email(str(payload.email))
    forgot_ip_limiter.hit(client_ip(request))
    forgot_email_limiter.hit(email)
    user = db.scalar(select(User).where(User.email == email))
    if user is not None and user.is_active:
        tasks.add_task(service.send_reset_email, user)
    return {
        "detail": "Se houver uma conta com este e-mail, enviamos um link para criar uma nova "
        "senha. Ele vale por 1 hora."
    }


def _user_from_reset(db: Session, token: str) -> User:
    data = read_reset_token(token)
    user = db.get(User, data[0]) if data else None
    if user is None or not user.is_active or not invite_matches(data[1], user.password_hash):
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            "Este link expirou ou já foi usado. Peça um novo em “Esqueci minha senha”.",
        )
    return user


@router.get("/reset-password/{token}", response_model=ResetInfo)
def reset_info(token: str, request: Request, db: Session = Depends(get_db)):
    reset_limiter.hit(client_ip(request))
    user = _user_from_reset(db, token)
    return ResetInfo(name=user.name, email=user.email)


@router.post("/reset-password/{token}", response_model=TokenResponse)
def reset_password(
    token: str,
    payload: ResetPasswordIn,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    """Define a nova senha, encerra as sessões antigas e já deixa a pessoa logada."""
    reset_limiter.hit(client_ip(request))
    user = _user_from_reset(db, token)
    user.password_hash = hash_password(payload.password)  # o link deixa de valer
    db.commit()
    service.revoke_all_refresh_tokens(db, user)
    _set_refresh_cookie(response, service.issue_refresh_token(db, user))
    return _token_response(user)
