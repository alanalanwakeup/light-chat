#include "VerifyGrpcClient.h"
#include "ConfigMgr.h"
#include "const.h"
#include "message.grpc.pb.h"
#include <grpcpp/grpcpp.h>
#include <chrono>

int RequestEmailCode(const std::string& email) {
    const auto socket = ConfigMgr::Inst()["VerifyServer"]["Socket"];
    if (socket.empty()) return RPCFailed;
    static auto stub = message::VarifyService::NewStub(
        grpc::CreateChannel("unix:" + socket, grpc::InsecureChannelCredentials()));
    grpc::ClientContext context;
    context.set_deadline(std::chrono::system_clock::now() + std::chrono::seconds(8));
    message::GetVarifyReq request;
    message::GetVarifyRsp reply;
    request.set_email(email);
    const auto status = stub->GetVarifyCode(&context, request, &reply);
    if (!status.ok() || reply.email() != email) return RPCFailed;
    return reply.error();
}
